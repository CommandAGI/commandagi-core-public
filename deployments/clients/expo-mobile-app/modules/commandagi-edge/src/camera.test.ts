jest.mock("react-native-web", () => ({ Platform: { OS: "android" } }), { virtual: true });
jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android" }), { virtual: true });

import {
  MAX_CAPTURE_BYTES,
  MobileVisibleCameraShim,
  capturePendingPhotoFromForeground,
  capturePhotoFromForeground,
  consumeCameraCaptureGrant,
  dismissPendingCameraCaptureProposal,
  getPendingCameraCaptureProposal,
  makeMobileCameraEdgeIntegrations,
  mobileVisibleCameraStatus,
  setMobileVisibleCameraBackend,
} from "./camera";

const JPEG = { base64: "/9j/2Q==", width: 640, height: 480 };

function installCapture(result = JPEG) {
  const capture = jest.fn(async () => result);
  setMobileVisibleCameraBackend({ available: () => true, capture });
  return capture;
}

afterEach(() => {
  const proposal = getPendingCameraCaptureProposal();
  if (proposal) dismissPendingCameraCaptureProposal(proposal.id);
  const selected = mobileVisibleCameraStatus().grant;
  if (selected) consumeCameraCaptureGrant(selected.id);
  setMobileVisibleCameraBackend(null);
  jest.useRealTimers();
});

test("registers the exact visible-camera provider and content-free status", async () => {
  installCapture();
  const provider = new MobileVisibleCameraShim();
  expect(makeMobileCameraEdgeIntegrations().map(({ id, shim }) => [id, shim])).toEqual([
    ["camera-photo-library", "camera/mobile-visible-camera"],
  ]);
  await expect(provider.available()).resolves.toBe(true);
  expect(await provider.call("status", {})).toEqual({
    provider: "mobile-visible-camera",
    platformSupported: true,
    cameraReady: true,
    captureMode: "visible-owner-shutter",
    grantMode: "memory-only-single-use",
    maxCaptureBytes: MAX_CAPTURE_BYTES,
    pendingProposal: null,
    grant: null,
  });
  await expect(provider.call("status", { path: "/private" })).rejects.toThrow(
    "camera_payload_unsupported",
  );
});

test("remote proposal returns metadata while remote capture never reaches the shutter", async () => {
  const capture = installCapture();
  const provider = new MobileVisibleCameraShim();
  const result = (await provider.call("propose-capture", {})) as {
    proposal: { id: string; createdAt: number; expiresAt: number };
  };
  expect(result).toEqual({
    state: "pending-user-confirmation",
    proposal: {
      id: expect.stringMatching(/^camera-capture-/),
      createdAt: expect.any(Number),
      expiresAt: expect.any(Number),
    },
  });
  expect(JSON.stringify(result)).not.toMatch(/base64|path|uri|exif|location/iu);
  await expect(provider.call("capture", {})).rejects.toThrow("user_initiated_operation_required");
  expect(capture).not.toHaveBeenCalled();
});

test("the foreground shutter emits metadata only and one read consumes the JPEG", async () => {
  const capture = installCapture();
  const provider = new MobileVisibleCameraShim();
  const events: unknown[] = [];
  const unsubscribe = provider.subscribe((event) => events.push(event));
  const proposed = (await provider.call("propose-capture", {})) as {
    proposal: { id: string };
  };
  await capturePendingPhotoFromForeground(proposed.proposal.id);
  expect(capture).toHaveBeenCalledTimes(1);
  expect(events).toHaveLength(1);
  const eventText = JSON.stringify(events[0]);
  expect(eventText).not.toContain(JPEG.base64);
  expect(eventText).not.toMatch(/path|uri|exif|location/iu);
  const metadata = mobileVisibleCameraStatus().grant!;
  expect(events[0]).toMatchObject({
    event: "photo-captured",
    payload: { grant: metadata },
  });
  await expect(provider.call("read-capture", { grantId: metadata.id })).resolves.toEqual({
    ...metadata,
    base64: JPEG.base64,
  });
  expect(mobileVisibleCameraStatus().grant).toBeNull();
  await expect(provider.call("read-capture", { grantId: metadata.id })).rejects.toThrow(
    "camera_grant_missing_or_expired",
  );
  unsubscribe();
});

test("capture and read schemas reject overbroad or malformed data", async () => {
  const provider = new MobileVisibleCameraShim();
  installCapture({ ...JPEG, width: 0 });
  await expect(capturePhotoFromForeground()).rejects.toThrow("capture_width_invalid");
  installCapture({ ...JPEG, base64: "not base64" });
  await expect(capturePhotoFromForeground()).rejects.toThrow("capture_content_invalid");
  installCapture();
  const metadata = await capturePhotoFromForeground();
  await expect(
    provider.call("read-capture", { grantId: metadata.id, path: "/private" }),
  ).rejects.toThrow("camera_payload_unsupported");
  await expect(provider.call("read-capture", { grantId: "../grant" })).rejects.toThrow(
    "camera_grant_id_invalid",
  );
});

test("exact transport ceiling is accepted and a larger JPEG is rejected", async () => {
  const atLimit = `${"AAAA".repeat(Math.floor(MAX_CAPTURE_BYTES / 3))}AAA=`;
  installCapture({ base64: atLimit, width: 1024, height: 768 });
  const metadata = await capturePhotoFromForeground();
  expect(metadata.sizeBytes).toBe(MAX_CAPTURE_BYTES);
  consumeCameraCaptureGrant(metadata.id);

  installCapture({ base64: `${atLimit}AAAA`, width: 1024, height: 768 });
  await expect(capturePhotoFromForeground()).rejects.toThrow("capture_content_invalid");
});

test("proposal and grant expire after five minutes", async () => {
  jest.useFakeTimers();
  installCapture();
  const provider = new MobileVisibleCameraShim();
  await provider.call("propose-capture", {});
  jest.advanceTimersByTime(5 * 60 * 1000);
  expect(getPendingCameraCaptureProposal()).toBeNull();
  const metadata = await capturePhotoFromForeground();
  jest.advanceTimersByTime(5 * 60 * 1000);
  expect(mobileVisibleCameraStatus().grant).toBeNull();
  expect(() => consumeCameraCaptureGrant(metadata.id)).toThrow("camera_grant_missing_or_expired");
});
