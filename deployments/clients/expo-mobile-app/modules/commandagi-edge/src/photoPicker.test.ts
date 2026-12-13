jest.mock("react-native-web", () => ({ Platform: { OS: "android" } }), { virtual: true });
jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android" }), { virtual: true });
jest.mock("expo", () => ({ requireOptionalNativeModule: () => null }));

import { __setNativeModuleForTests, type CommandagiEdgeNativeModule } from "./CommandagiEdgeModule";
import {
  consumePhotoSelectionGrant,
  dismissPendingPhotoPickProposal,
  getPendingPhotoPickProposal,
  makeMobilePhotoPickerEdgeIntegrations,
  MAX_PHOTO_SELECTION_BYTES,
  MobilePhotoPickerShim,
  mobilePhotoPickerStatus,
  openPendingPhotoPickerFromForeground,
  pickPhotoFromForeground,
  subscribePendingPhotoPickProposal,
} from "./photoPicker";

const SAMPLE = {
  base64: "/9j/2Q==",
  width: 2,
  height: 3,
  sizeBytes: 4,
  mediaType: "image/jpeg",
} as const;

function installPicker(result: unknown = SAMPLE): jest.Mock<Promise<unknown>, []> {
  const pickPhoto = jest.fn(async () => result);
  __setNativeModuleForTests({ pickPhoto } as unknown as CommandagiEdgeNativeModule);
  return pickPhoto;
}

afterEach(() => {
  const proposal = getPendingPhotoPickProposal();
  if (proposal) dismissPendingPhotoPickProposal(proposal.id);
  const selected = mobilePhotoPickerStatus().grant;
  if (selected) consumePhotoSelectionGrant(selected.id);
  __setNativeModuleForTests(null);
  jest.useRealTimers();
});

test("registers the bounded mobile photo-picker identity and content-free status", async () => {
  installPicker();
  const provider = new MobilePhotoPickerShim();
  expect(makeMobilePhotoPickerEdgeIntegrations().map(({ id, shim }) => [id, shim])).toEqual([
    ["camera-photo-library", "camera/mobile-photo-picker"],
  ]);
  await expect(provider.available()).resolves.toBe(true);
  expect(await provider.call("status", {})).toEqual({
    provider: "mobile-photo-picker",
    platformSupported: true,
    pickerAvailable: true,
    selectionMode: "single-photo",
    grantMode: "memory-only-single-use",
    outputMediaType: "image/jpeg",
    maxPhotoBytes: MAX_PHOTO_SELECTION_BYTES,
    pendingProposal: null,
    grant: null,
  });
  await expect(provider.call("status", { path: "/private" })).rejects.toThrow(
    "photo_picker_payload_unsupported",
  );
});

test("remote callers can stage only metadata and cannot manufacture the picker gesture", async () => {
  const pickPhoto = installPicker();
  const provider = new MobilePhotoPickerShim();
  const result = (await provider.call("propose-pick", {})) as {
    state: string;
    proposal: { id: string; createdAt: number; expiresAt: number };
  };
  expect(result).toEqual({
    state: "pending-user-confirmation",
    proposal: {
      id: expect.stringMatching(/^photo-pick-/),
      createdAt: expect.any(Number),
      expiresAt: expect.any(Number),
    },
  });
  expect(JSON.stringify(result)).not.toMatch(/base64|path|uri|exif|location/iu);
  expect(pickPhoto).not.toHaveBeenCalled();
  await expect(provider.call("pick", {})).rejects.toThrow("user_initiated_operation_required");
  await expect(provider.call("propose-pick", { album: "recent" })).rejects.toThrow(
    "photo_picker_payload_unsupported",
  );
  expect(pickPhoto).not.toHaveBeenCalled();
});

test("foreground approval invokes the system picker and emits metadata only", async () => {
  const pickPhoto = installPicker();
  const provider = new MobilePhotoPickerShim();
  const events: unknown[] = [];
  const unsubscribe = provider.subscribe((event) => events.push(event));
  const proposed = (await provider.call("propose-pick", {})) as { proposal: { id: string } };

  await openPendingPhotoPickerFromForeground(proposed.proposal.id);
  expect(pickPhoto).toHaveBeenCalledTimes(1);
  expect(getPendingPhotoPickProposal()).toBeNull();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    event: "photo-selected",
    payload: {
      grant: {
        id: expect.stringMatching(/^photo-grant-/),
        width: SAMPLE.width,
        height: SAMPLE.height,
        sizeBytes: SAMPLE.sizeBytes,
        mediaType: SAMPLE.mediaType,
      },
    },
  });
  const serialized = JSON.stringify(events[0]);
  expect(serialized).not.toContain(SAMPLE.base64);
  expect(serialized).not.toMatch(/path|uri|exif|location/iu);
  unsubscribe();
});

test("one throwing event subscriber cannot fail selection or suppress another subscriber", async () => {
  installPicker();
  const provider = new MobilePhotoPickerShim();
  const observed: unknown[] = [];
  const stopThrowing = provider.subscribe(() => {
    throw new Error("subscriber_failed");
  });
  const stopObserved = provider.subscribe((event) => observed.push(event));

  await expect(pickPhotoFromForeground()).resolves.toMatchObject({
    id: expect.stringMatching(/^photo-grant-/),
  });
  expect(observed).toHaveLength(1);
  stopThrowing();
  stopObserved();
});

test("read uses a closed schema, returns the JPEG once, and consumes its grant", async () => {
  installPicker();
  const provider = new MobilePhotoPickerShim();
  const metadata = await pickPhotoFromForeground();
  expect(metadata).not.toBeNull();

  await expect(
    provider.call("read-selection", { grantId: metadata!.id, uri: "content://private" }),
  ).rejects.toThrow("photo_picker_payload_unsupported");
  await expect(provider.call("read-selection", { grantId: "../grant" })).rejects.toThrow(
    "photo_selection_grant_id_invalid",
  );
  await expect(provider.call("read-selection", { grantId: metadata!.id })).resolves.toEqual({
    ...metadata,
    base64: SAMPLE.base64,
  });
  expect(mobilePhotoPickerStatus().grant).toBeNull();
  await expect(provider.call("read-selection", { grantId: metadata!.id })).rejects.toThrow(
    "photo_selection_grant_missing_or_expired",
  );
});

test("picker cancellation creates no grant or event", async () => {
  installPicker(null);
  const provider = new MobilePhotoPickerShim();
  const events: unknown[] = [];
  const unsubscribe = provider.subscribe((event) => events.push(event));

  await expect(pickPhotoFromForeground()).resolves.toBeNull();
  expect(mobilePhotoPickerStatus().grant).toBeNull();
  expect(events).toEqual([]);
  unsubscribe();
});

test("opening a fresh picker revokes an older grant even when the owner cancels", async () => {
  installPicker();
  const selected = await pickPhotoFromForeground();
  expect(mobilePhotoPickerStatus().grant?.id).toBe(selected!.id);

  installPicker(null);
  await expect(pickPhotoFromForeground()).resolves.toBeNull();
  expect(mobilePhotoPickerStatus().grant).toBeNull();
  expect(() => consumePhotoSelectionGrant(selected!.id)).toThrow(
    "photo_selection_grant_missing_or_expired",
  );
});

test.each([
  [{ ...SAMPLE, uri: "content://private" }, "photo_picker_payload_unsupported"],
  [{ ...SAMPLE, path: "/private/photo.jpg" }, "photo_picker_payload_unsupported"],
  [{ ...SAMPLE, exif: { GPSLatitude: 1 } }, "photo_picker_payload_unsupported"],
  [{ ...SAMPLE, location: { latitude: 1 } }, "photo_picker_payload_unsupported"],
  [{ ...SAMPLE, mediaType: "image/png" }, "photo_selection_media_type_invalid"],
  [{ ...SAMPLE, base64: "not base64" }, "photo_selection_content_invalid"],
  [{ ...SAMPLE, sizeBytes: 3 }, "photo_selection_content_invalid"],
  [{ ...SAMPLE, width: 0 }, "photo_selection_width_invalid"],
  [{ ...SAMPLE, height: 20_000 }, "photo_selection_height_invalid"],
  [{ ...SAMPLE, sizeBytes: MAX_PHOTO_SELECTION_BYTES + 1 }, "photo_selection_size_invalid"],
  [[SAMPLE], "photo_selection_invalid"],
])("rejects malformed or overbroad native photo output %#", async (native, code) => {
  installPicker(native);
  await expect(pickPhotoFromForeground()).rejects.toThrow(code);
  expect(mobilePhotoPickerStatus().grant).toBeNull();
});

test("accepts the exact 512 KiB transport ceiling", async () => {
  const base64 = `/9j/${"AAAA".repeat((MAX_PHOTO_SELECTION_BYTES - 5) / 3)}/9k=`;
  expect(base64.length).toBe(Math.ceil(MAX_PHOTO_SELECTION_BYTES / 3) * 4);
  installPicker({
    base64,
    width: 1024,
    height: 768,
    sizeBytes: MAX_PHOTO_SELECTION_BYTES,
    mediaType: "image/jpeg",
  });
  const metadata = await pickPhotoFromForeground();
  expect(metadata?.sizeBytes).toBe(MAX_PHOTO_SELECTION_BYTES);
  expect(consumePhotoSelectionGrant(metadata!.id).base64).toHaveLength(base64.length);
});

test("a new photo revokes the prior in-memory grant", async () => {
  installPicker(SAMPLE);
  const first = await pickPhotoFromForeground();
  installPicker({ ...SAMPLE, width: 4 });
  const second = await pickPhotoFromForeground();

  expect(second!.id).not.toBe(first!.id);
  expect(mobilePhotoPickerStatus().grant?.id).toBe(second!.id);
  expect(() => consumePhotoSelectionGrant(first!.id)).toThrow(
    "photo_selection_grant_missing_or_expired",
  );
  expect(consumePhotoSelectionGrant(second!.id).width).toBe(4);
});

test("proposal and selection grant expire after five minutes", async () => {
  jest.useFakeTimers();
  installPicker();
  const provider = new MobilePhotoPickerShim();
  await provider.call("propose-pick", {});
  expect(getPendingPhotoPickProposal()).not.toBeNull();
  jest.advanceTimersByTime(5 * 60 * 1000);
  expect(getPendingPhotoPickProposal()).toBeNull();

  const metadata = await pickPhotoFromForeground();
  jest.advanceTimersByTime(5 * 60 * 1000);
  expect(mobilePhotoPickerStatus().grant).toBeNull();
  expect(() => consumePhotoSelectionGrant(metadata!.id)).toThrow(
    "photo_selection_grant_missing_or_expired",
  );
});

test("proposal subscriptions and provider disposal clean up picker state", async () => {
  installPicker();
  const observed: Array<string | null> = [];
  const unsubscribe = subscribePendingPhotoPickProposal((proposal) =>
    observed.push(proposal?.id ?? null),
  );
  const provider = new MobilePhotoPickerShim();
  const result = (await provider.call("propose-pick", {})) as { proposal: { id: string } };
  expect(observed).toEqual([result.proposal.id]);
  unsubscribe();
  await pickPhotoFromForeground();
  provider.dispose();
  expect(getPendingPhotoPickProposal()).toBeNull();
  expect(mobilePhotoPickerStatus().grant).toBeNull();
  expect(observed).toEqual([result.proposal.id]);
});

test("disposal makes an in-flight native selection stale across account lifecycles", async () => {
  let resolveSelection: (value: unknown) => void = () => {};
  const pickPhoto = jest.fn(
    () =>
      new Promise<unknown>((resolve) => {
        resolveSelection = resolve;
      }),
  );
  __setNativeModuleForTests({ pickPhoto } as unknown as CommandagiEdgeNativeModule);
  const provider = new MobilePhotoPickerShim();
  const events: unknown[] = [];
  provider.subscribe((event) => events.push(event));

  const pendingSelection = pickPhotoFromForeground();
  expect(pickPhoto).toHaveBeenCalledTimes(1);
  provider.dispose();
  resolveSelection(SAMPLE);

  await expect(pendingSelection).resolves.toBeNull();
  expect(events).toEqual([]);
  expect(mobilePhotoPickerStatus().grant).toBeNull();

  installPicker(SAMPLE);
  const nextSession = await pickPhotoFromForeground();
  expect(nextSession).not.toBeNull();
  expect(consumePhotoSelectionGrant(nextSession!.id).base64).toBe(SAMPLE.base64);
  expect(events).toEqual([]);
});
