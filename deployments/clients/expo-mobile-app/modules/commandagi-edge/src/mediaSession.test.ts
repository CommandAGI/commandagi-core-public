jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android" }), { virtual: true });
jest.mock("expo", () => ({ requireOptionalNativeModule: () => null }));

import { __setNativeModuleForTests, type CommandagiEdgeNativeModule } from "./CommandagiEdgeModule";
import {
  AndroidMediaSessionShim,
  MAX_ANDROID_MEDIA_SESSIONS,
  makeAndroidMediaSessionEdgeIntegrations,
  normalizeMediaSnapshot,
  parseMediaTransport,
} from "./mediaSession";

const SESSION_ID = "12345678-1234-1234-1234-123456789abc";

function nativeMock(overrides: Partial<CommandagiEdgeNativeModule> = {}) {
  let enabled = true;
  let mediaListener: ((event: unknown) => void) | null = null;
  const module = {
    addListener: jest.fn((eventName: string, listener: (event: unknown) => void) => {
      if (eventName === "onMediaPlaybackChanged") mediaListener = listener;
      return { remove: jest.fn(() => (mediaListener = null)) };
    }),
    mediaSessionStatus: jest.fn(async () => ({
      provider: "android-media-session",
      platformSupported: true,
      sharingEnabled: enabled,
      permissionGranted: true,
      serviceConnected: true,
      activeSessionCount: enabled ? 1 : 0,
    })),
    setMediaSessionSharingEnabled: jest.fn(async (next: boolean) => {
      enabled = next;
      return {
        provider: "android-media-session",
        platformSupported: true,
        sharingEnabled: enabled,
        permissionGranted: true,
        serviceConnected: true,
        activeSessionCount: enabled ? 1 : 0,
      };
    }),
    openNotificationSettings: jest.fn(async () => true),
    listMediaSessions: jest.fn(async () => ({
      capturedAt: 100,
      sessions: [
        {
          sessionId: SESSION_ID,
          revision: 3,
          packageName: "com.example.music",
          appLabel: "Music",
          state: "playing",
          supportedActions: ["pause", "seek", "next"],
          title: "Track",
          artist: "Artist",
          positionMs: 10_000,
          durationMs: 30_000,
          artwork: "must-not-egress",
          mediaUri: "must-not-egress",
          queue: ["must-not-egress"],
        },
      ],
    })),
    controlMediaSession: jest.fn(async () => ({
      requested: true,
      sessionId: SESSION_ID,
      revision: 3,
      action: "pause",
    })),
    ...overrides,
  } as unknown as jest.Mocked<CommandagiEdgeNativeModule>;
  return {
    module,
    emitMedia: (event: unknown) => mediaListener?.(event),
  };
}

afterEach(() => __setNativeModuleForTests(null));

describe("Android media sessions", () => {
  it("registers only the exact Android provider and keeps authorization local", async () => {
    const { module } = nativeMock();
    __setNativeModuleForTests(module);
    const providers = makeAndroidMediaSessionEdgeIntegrations();

    expect(providers.map(({ id, shim }) => [id, shim])).toEqual([
      ["media-session", "media/android-session"],
    ]);
    await expect(providers[0]!.call("authorize", {})).rejects.toThrow(
      "user_initiated_operation_required",
    );
    expect(module.openNotificationSettings).not.toHaveBeenCalled();
  });

  it("returns redacted status and lets remote stop only narrow the media bridge", async () => {
    const { module } = nativeMock();
    const provider = new AndroidMediaSessionShim();
    __setNativeModuleForTests(module);

    await expect(provider.call("status", {})).resolves.toMatchObject({
      provider: "android-media-session",
      sharingEnabled: true,
      activeSessionCount: 1,
      maxActiveSessions: 8,
      authorization: "android-notification-access-plus-media-sharing-toggle",
    });
    expect(JSON.stringify(await provider.call("status", {}))).not.toContain(SESSION_ID);
    await expect(provider.call("stop-sharing", {})).resolves.toMatchObject({
      sharingEnabled: false,
      activeSessionCount: 0,
    });
    expect(module.setMediaSessionSharingEnabled).toHaveBeenCalledWith(false);
  });

  it("returns only bounded now-playing fields and addresses transport by id plus revision", async () => {
    const { module } = nativeMock();
    const provider = new AndroidMediaSessionShim();
    __setNativeModuleForTests(module);

    const snapshot = await provider.call("now-playing", {});
    expect(snapshot).toEqual({
      capturedAt: 100,
      sessions: [
        {
          sessionId: SESSION_ID,
          revision: 3,
          packageName: "com.example.music",
          appLabel: "Music",
          state: "playing",
          supportedActions: ["pause", "seek", "next"],
          title: "Track",
          artist: "Artist",
          positionMs: 10_000,
          durationMs: 30_000,
        },
      ],
    });
    await expect(
      provider.call("transport", {
        sessionId: SESSION_ID,
        revision: 3,
        action: "seek",
        positionMs: 20_000,
      }),
    ).resolves.toEqual({
      requested: true,
      sessionId: SESSION_ID,
      revision: 3,
      action: "seek",
    });
    expect(module.controlMediaSession).toHaveBeenCalledWith(SESSION_ID, 3, "seek", 20_000);
  });

  it("rejects target-free, stale-shaped, extra, unsupported, and invalid seek payloads", () => {
    expect(() => parseMediaTransport({ action: "pause", revision: 1 })).toThrow(
      "media_session_id_invalid",
    );
    expect(() =>
      parseMediaTransport({
        sessionId: SESSION_ID,
        revision: 0,
        action: "pause",
      }),
    ).toThrow("media_session_revision_invalid");
    expect(() =>
      parseMediaTransport({
        sessionId: SESSION_ID,
        revision: 1,
        action: "volume",
      }),
    ).toThrow("media_transport_action_invalid");
    expect(() =>
      parseMediaTransport({
        sessionId: SESSION_ID,
        revision: 1,
        action: "pause",
        positionMs: 1,
      }),
    ).toThrow("media_session_payload_unsupported");
    expect(() =>
      parseMediaTransport({
        sessionId: SESSION_ID,
        revision: 1,
        action: "seek",
        positionMs: -1,
      }),
    ).toThrow("media_seek_position_invalid");
  });

  it("caps hostile session lists and deduplicates playback events", () => {
    const sessions = Array.from({ length: 20 }, (_, index) => ({
      sessionId: `${String(index).padStart(8, "0")}-1234-1234-1234-123456789abc`,
      revision: 1,
      packageName: `com.example.player${index}`,
      appLabel: "x".repeat(400),
      state: "paused",
      supportedActions: ["play", "play", "volume"],
      title: "y".repeat(900),
    }));
    expect(normalizeMediaSnapshot({ capturedAt: 1, sessions }).sessions).toHaveLength(
      MAX_ANDROID_MEDIA_SESSIONS,
    );

    const { module, emitMedia } = nativeMock();
    __setNativeModuleForTests(module);
    const provider = new AndroidMediaSessionShim();
    const emitted: unknown[] = [];
    const unsubscribe = provider.subscribe((event) => emitted.push(event));
    const payload = { observedAt: 20, sessions: [sessions[0]] };
    emitMedia(payload);
    emitMedia(payload);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      event: "playback-changed",
      payload: {
        sessions: [
          {
            supportedActions: ["play"],
            appLabel: expect.stringMatching(/^x{256}$/u),
            title: expect.stringMatching(/^y{512}$/u),
          },
        ],
      },
    });
    unsubscribe();
  });
});
