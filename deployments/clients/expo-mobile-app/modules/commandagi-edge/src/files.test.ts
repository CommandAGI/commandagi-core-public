jest.mock("react-native-web", () => ({ Platform: { OS: "android" } }), { virtual: true });
jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android" }), { virtual: true });
jest.mock("expo", () => ({ requireOptionalNativeModule: () => null }));

import { __setNativeModuleForTests, type CommandagiEdgeNativeModule } from "./CommandagiEdgeModule";
import {
  consumeSelectedDocumentGrant,
  dismissPendingDocumentPickProposal,
  getPendingDocumentPickProposal,
  MAX_DOCUMENT_BYTES,
  MobileDocumentPickerShim,
  mobileDocumentPickerStatus,
  openPendingDocumentPickerFromForeground,
  pickDocumentFromForeground,
  subscribePendingDocumentPickProposal,
} from "./files";

const SAMPLE = {
  name: "notes.txt",
  mediaType: "text/plain",
  sizeBytes: 5,
  base64: "aGVsbG8=",
};

function installPicker(result: unknown = SAMPLE): jest.Mock<Promise<unknown>, []> {
  const pickDocument = jest.fn(async () => result);
  __setNativeModuleForTests({ pickDocument } as unknown as CommandagiEdgeNativeModule);
  return pickDocument;
}

afterEach(() => {
  const proposal = getPendingDocumentPickProposal();
  if (proposal) dismissPendingDocumentPickProposal(proposal.id);
  const selected = mobileDocumentPickerStatus().grant;
  if (selected) consumeSelectedDocumentGrant(selected.id);
  __setNativeModuleForTests(null);
  jest.useRealTimers();
});

test("registers the exact bounded mobile document-picker identity and content-free status", async () => {
  installPicker();
  const provider = new MobileDocumentPickerShim();
  expect([provider.id, provider.shim, provider.events]).toEqual([
    "embodiment-files",
    "files/mobile-document-picker",
    ["file-selected"],
  ]);
  await expect(provider.available()).resolves.toBe(true);
  expect(await provider.call("status", {})).toEqual({
    provider: "mobile-document-picker",
    platformSupported: true,
    pickerAvailable: true,
    selectionMode: "single-file",
    grantMode: "memory-only-single-use",
    maxFileBytes: MAX_DOCUMENT_BYTES,
    pendingProposal: null,
    grant: null,
  });
  await expect(provider.call("status", { path: "/private" })).rejects.toThrow(
    "document_payload_unsupported",
  );
});

test("remote callers can only stage metadata and cannot manufacture the picker gesture", async () => {
  const pickDocument = installPicker();
  const provider = new MobileDocumentPickerShim();
  const result = (await provider.call("propose-pick", {})) as {
    state: string;
    proposal: { id: string; createdAt: number; expiresAt: number };
  };
  expect(result.state).toBe("pending-user-confirmation");
  expect(result.proposal).toEqual({
    id: expect.stringMatching(/^file-pick-/),
    createdAt: expect.any(Number),
    expiresAt: expect.any(Number),
  });
  expect(JSON.stringify(result)).not.toMatch(/name|mediaType|sizeBytes|base64|path|uri/iu);
  expect(mobileDocumentPickerStatus().pendingProposal).toEqual(result.proposal);
  expect(pickDocument).not.toHaveBeenCalled();

  await expect(provider.call("pick", {})).rejects.toThrow("user_initiated_operation_required");
  await expect(provider.call("propose-pick", { accept: ["text/plain"] })).rejects.toThrow(
    "document_payload_unsupported",
  );
  expect(pickDocument).not.toHaveBeenCalled();
});

test("only foreground approval invokes the native picker and emits bounded metadata", async () => {
  const pickDocument = installPicker();
  const provider = new MobileDocumentPickerShim();
  const events: unknown[] = [];
  const unsubscribe = provider.subscribe((event) => events.push(event));
  const result = (await provider.call("propose-pick", {})) as {
    proposal: { id: string };
  };

  await openPendingDocumentPickerFromForeground(result.proposal.id);
  expect(pickDocument).toHaveBeenCalledTimes(1);
  expect(getPendingDocumentPickProposal()).toBeNull();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    event: "file-selected",
    payload: {
      grant: {
        id: expect.stringMatching(/^file-grant-/),
        createdAt: expect.any(Number),
        expiresAt: expect.any(Number),
      },
      file: {
        name: "notes.txt",
        mediaType: "text/plain",
        sizeBytes: 5,
      },
    },
  });
  const serializedEvent = JSON.stringify(events[0]);
  expect(serializedEvent).not.toContain(SAMPLE.base64);
  expect(serializedEvent).not.toMatch(/path|uri/iu);

  const status = mobileDocumentPickerStatus();
  expect(status.grant).toEqual((events[0] as any).payload.grant);
  expect(JSON.stringify(status.grant)).not.toMatch(/name|mediaType|sizeBytes|base64|path|uri/iu);
  unsubscribe();
});

test("one throwing event subscriber cannot fail selection or suppress another subscriber", async () => {
  installPicker();
  const provider = new MobileDocumentPickerShim();
  const observed: unknown[] = [];
  const stopThrowing = provider.subscribe(() => {
    throw new Error("subscriber_failed");
  });
  const stopObserved = provider.subscribe((event) => observed.push(event));

  await expect(pickDocumentFromForeground()).resolves.toMatchObject({
    id: expect.stringMatching(/^file-grant-/),
  });
  expect(observed).toHaveLength(1);
  stopThrowing();
  stopObserved();
});

test("read uses a closed grant-id schema, returns selected data once, and consumes the grant", async () => {
  installPicker();
  const provider = new MobileDocumentPickerShim();
  const metadata = await pickDocumentFromForeground();
  expect(metadata).not.toBeNull();
  const id = metadata!.id;

  await expect(provider.call("read", { grantId: id, path: "/private" })).rejects.toThrow(
    "document_payload_unsupported",
  );
  await expect(provider.call("read", { grantId: "../grant" })).rejects.toThrow(
    "document_grant_id_invalid",
  );
  await expect(provider.call("read", { grantId: id })).resolves.toEqual({
    id,
    ...SAMPLE,
  });
  expect(mobileDocumentPickerStatus().grant).toBeNull();
  await expect(provider.call("read", { grantId: id })).rejects.toThrow(
    "document_grant_missing_or_expired",
  );
});

test("picker cancellation creates no grant or event", async () => {
  installPicker(null);
  const provider = new MobileDocumentPickerShim();
  const events: unknown[] = [];
  const unsubscribe = provider.subscribe((event) => events.push(event));

  await expect(pickDocumentFromForeground()).resolves.toBeNull();
  expect(mobileDocumentPickerStatus().grant).toBeNull();
  expect(events).toEqual([]);
  unsubscribe();
});

test.each([
  [{ ...SAMPLE, path: "/private/file" }, "document_payload_unsupported"],
  [{ ...SAMPLE, uri: "content://private" }, "document_payload_unsupported"],
  [{ ...SAMPLE, name: "../private.txt" }, "document_name_invalid"],
  [{ ...SAMPLE, name: "private\\file.txt" }, "document_name_invalid"],
  [{ ...SAMPLE, base64: "not base64" }, "document_content_invalid"],
  [{ ...SAMPLE, sizeBytes: 4 }, "document_content_invalid"],
  [{ ...SAMPLE, sizeBytes: MAX_DOCUMENT_BYTES + 1 }, "document_size_invalid"],
  [[SAMPLE], "document_selection_invalid"],
])("rejects malformed or overbroad native picker output %#", async (native, code) => {
  installPicker(native);
  await expect(pickDocumentFromForeground()).rejects.toThrow(code);
  expect(mobileDocumentPickerStatus().grant).toBeNull();
});

test("accepts the exact 512 KiB raw ceiling and normalizes an invalid media type", async () => {
  const base64 = `${"AAAA".repeat(Math.floor(MAX_DOCUMENT_BYTES / 3))}AAA=`;
  expect(base64.length).toBe(Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4);
  installPicker({
    name: "bounded.bin",
    mediaType: "not a media type",
    sizeBytes: MAX_DOCUMENT_BYTES,
    base64,
  });
  const metadata = await pickDocumentFromForeground();
  const result = consumeSelectedDocumentGrant(metadata!.id);
  expect(result).toMatchObject({
    name: "bounded.bin",
    mediaType: "application/octet-stream",
    sizeBytes: MAX_DOCUMENT_BYTES,
  });
  expect(result.base64).toHaveLength(base64.length);
});

test("a new selection revokes the prior in-memory grant", async () => {
  installPicker(SAMPLE);
  const first = await pickDocumentFromForeground();
  installPicker({ ...SAMPLE, name: "replacement.txt" });
  const second = await pickDocumentFromForeground();

  expect(second!.id).not.toBe(first!.id);
  expect(mobileDocumentPickerStatus().grant?.id).toBe(second!.id);
  expect(() => consumeSelectedDocumentGrant(first!.id)).toThrow(
    "document_grant_missing_or_expired",
  );
  expect(consumeSelectedDocumentGrant(second!.id).name).toBe("replacement.txt");
});

test("proposal and selected grant expire after five minutes", async () => {
  jest.useFakeTimers();
  installPicker();
  const provider = new MobileDocumentPickerShim();
  await provider.call("propose-pick", {});
  expect(getPendingDocumentPickProposal()).not.toBeNull();
  jest.advanceTimersByTime(5 * 60 * 1000);
  expect(getPendingDocumentPickProposal()).toBeNull();

  const metadata = await pickDocumentFromForeground();
  jest.advanceTimersByTime(5 * 60 * 1000);
  expect(mobileDocumentPickerStatus().grant).toBeNull();
  expect(() => consumeSelectedDocumentGrant(metadata!.id)).toThrow(
    "document_grant_missing_or_expired",
  );
});

test("proposal subscriptions publish only their own handoff and unsubscribe cleanly", async () => {
  installPicker();
  const observed: Array<string | null> = [];
  const unsubscribe = subscribePendingDocumentPickProposal((proposal) =>
    observed.push(proposal?.id ?? null),
  );
  const result = (await new MobileDocumentPickerShim().call("propose-pick", {})) as {
    proposal: { id: string };
  };
  expect(observed).toEqual([result.proposal.id]);
  unsubscribe();
  dismissPendingDocumentPickProposal(result.proposal.id);
  expect(observed).toEqual([result.proposal.id]);
});
