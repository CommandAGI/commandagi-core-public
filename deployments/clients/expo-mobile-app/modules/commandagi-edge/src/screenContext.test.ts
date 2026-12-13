jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android" }), { virtual: true });

import { PhoneScreenSessionController, type ScreenBackend } from "../../../src/phoneScreen";
import {
  MAX_SCREEN_SNAPSHOT_BYTES,
  MobileHostScreenShim,
  makeMobileScreenEdgeIntegrations,
} from "./screenContext";

function setup(frame = "/9j/2Q==") {
  const backend: jest.Mocked<ScreenBackend> = {
    isSupported: jest.fn(async () => true),
    start: jest.fn(async () => true),
    stop: jest.fn(async () => {}),
    pullFrame: jest.fn(async () => frame),
  };
  const session = new PhoneScreenSessionController({
    backend,
    firstFrameTimeoutMs: 20,
    firstFramePollMs: 1,
  });
  return { backend, session, provider: new MobileHostScreenShim({ session }) };
}

describe("MobileHostScreenShim", () => {
  it("registers the exact coordination binding only when a shared session is injected", () => {
    const { session } = setup();
    expect(makeMobileScreenEdgeIntegrations()).toEqual([]);
    expect(makeMobileScreenEdgeIntegrations({ session }).map(({ id, shim }) => [id, shim])).toEqual(
      [["screen-context", "screen/mobile-host-screen"]],
    );
  });

  it("reports bounded state without pixels and rejects remote start", async () => {
    const { session, provider } = setup();
    expect(await provider.available()).toBe(true);
    expect(await provider.call("status", {})).toEqual({
      provider: "mobile-host-screen",
      platformSupported: true,
      supportChecked: true,
      startRequested: false,
      captureEnabled: false,
      frameReady: false,
      captureAuthority: "foreground-screen-toggle-and-os-consent",
      stream: "host-screen-channel",
      snapshotMode: "active-source-only",
      maxSnapshotBytes: MAX_SCREEN_SNAPSHOT_BYTES,
      stopSemantics: "stop-commandagi-capture",
    });

    await expect(provider.call("start", {})).rejects.toThrow("user_initiated_operation_required");
    expect(session.status().captureEnabled).toBe(false);
  });

  it("returns one validated bounded snapshot only from an active capture", async () => {
    const { session, provider } = setup();
    await expect(provider.call("snapshot", {})).rejects.toThrow(
      "screen_snapshot_requires_active_capture",
    );
    await session.startFromForeground();

    await expect(provider.call("snapshot", {})).resolves.toEqual({
      capturedAt: expect.any(Number),
      mediaType: "image/jpeg",
      sizeBytes: 4,
      base64: "/9j/2Q==",
    });
  });

  it("rejects oversized frames rather than widening the host result envelope", async () => {
    const oversized = "/9j/" + "AAAA".repeat(Math.ceil((MAX_SCREEN_SNAPSHOT_BYTES + 1) / 3));
    const { session, provider } = setup(oversized);
    await session.startFromForeground();

    await expect(provider.call("snapshot", {})).rejects.toThrow(
      "screen_snapshot_invalid_or_oversized",
    );
  });

  it("rejects canonical base64 that is not a JPEG", async () => {
    const { session, provider } = setup("Zm9v");
    await session.startFromForeground();
    await expect(provider.call("snapshot", {})).rejects.toThrow(
      "screen_snapshot_invalid_or_oversized",
    );
  });

  it("stops local authority and rejects payload smuggling", async () => {
    const { backend, session, provider } = setup();
    await session.startFromForeground();

    await expect(provider.call("stop", { reason: "private" })).rejects.toThrow(
      "screen_payload_unsupported",
    );
    await expect(provider.call("stop", {})).resolves.toMatchObject({
      captureEnabled: false,
      frameReady: false,
    });
    expect(backend.stop).toHaveBeenCalledTimes(1);
  });
});
