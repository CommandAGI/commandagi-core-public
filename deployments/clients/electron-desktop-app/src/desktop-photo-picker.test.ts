import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import sharp from "sharp";

import {
  DESKTOP_PHOTO_PICK_PROPOSAL_TTL_MS,
  DESKTOP_PHOTO_SELECTION_GRANT_TTL_MS,
  DesktopPhotoPickerProvider,
  DesktopPhotoPickerSessionBridge,
  MAX_DESKTOP_PHOTO_BYTES,
  MAX_DESKTOP_PHOTO_DIMENSION,
  rerasterizeDesktopPhoto,
  type DesktopPhotoPickerBackend,
  type DesktopPhotoSelection,
} from "./desktop-photo-picker.js";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

class TimerHarness {
  now = 10_000;
  private sequence = 0;
  private timers = new Map<number, { at: number; callback: () => void }>();

  setTimer = (callback: () => void, delayMs: number): ReturnType<typeof setTimeout> => {
    const id = ++this.sequence;
    this.timers.set(id, { at: this.now + delayMs, callback });
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  clearTimer = (timer: ReturnType<typeof setTimeout>): void => {
    this.timers.delete(timer as unknown as number);
  };

  advance(ms: number): void {
    this.now += ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= this.now)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!due) return;
      this.timers.delete(due[0]);
      due[1].callback();
    }
  }
}

function sampleSelection(overrides: Partial<DesktopPhotoSelection> = {}): DesktopPhotoSelection {
  return {
    bytes: JPEG.slice(),
    width: 2,
    height: 3,
    mediaType: "image/jpeg",
    ...overrides,
  };
}

function makeHarness(selection: DesktopPhotoSelection | null = sampleSelection()): {
  provider: DesktopPhotoPickerProvider;
  backend: DesktopPhotoPickerBackend & { calls: number };
  timer: TimerHarness;
  statusChanges: number[];
} {
  const timer = new TimerHarness();
  const statusChanges: number[] = [];
  let randomValue = 0;
  const backend = {
    calls: 0,
    available: () => true,
    selectPhoto: async () => {
      backend.calls += 1;
      return selection;
    },
  };
  const provider = new DesktopPhotoPickerProvider({
    backend,
    platform: "macos",
    now: () => timer.now,
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer,
    secureRandomBytes: (length) => {
      randomValue += 1;
      return new Uint8Array(length).fill(randomValue);
    },
    onStatusChanged: () => statusChanges.push(timer.now),
  });
  return { provider, backend, timer, statusChanges };
}

async function propose(provider: {
  call(operation: string, args: Record<string, unknown>): Promise<unknown>;
}): Promise<string> {
  const result = (await provider.call("propose-pick", {})) as {
    proposal: { id: string };
  };
  return result.proposal.id;
}

test("registers the concrete desktop picker identity and a content-free status", async () => {
  const { provider } = makeHarness();
  assert.equal(provider.id, "camera-photo-library");
  assert.equal(provider.shim, "camera/desktop-photo-picker");
  assert.deepEqual(provider.events, ["photo-selected"]);
  assert.equal(await provider.available(), true);
  assert.deepEqual(await provider.call("status", {}), {
    provider: "electron-desktop-photo-picker",
    platform: "macos",
    pickerAvailable: true,
    pickerBusy: false,
    selectionMode: "single-photo",
    grantMode: "memory-only-single-use",
    outputMediaType: "image/jpeg",
    maxPhotoBytes: MAX_DESKTOP_PHOTO_BYTES,
    maxDimension: MAX_DESKTOP_PHOTO_DIMENSION,
    pendingProposal: null,
    grant: null,
  });
  await assert.rejects(
    provider.call("status", { path: "/private/photo.jpg" }),
    /desktop_photo_picker_payload_unsupported/u,
  );
});

test("remote calls can stage metadata but cannot open or parameterize the picker", async () => {
  const { provider, backend } = makeHarness();
  const result = (await provider.call("propose-pick", {})) as Record<string, unknown>;
  assert.equal(result.state, "pending-user-confirmation");
  assert.match(JSON.stringify(result), /photo-pick-[a-f0-9]{32}/u);
  assert.doesNotMatch(
    JSON.stringify(result),
    /base64|bytes|filename|path|uri|exif|location|album/iu,
  );
  assert.equal(backend.calls, 0);
  await assert.rejects(provider.call("pick", {}), /user_initiated_operation_required/u);
  await assert.rejects(
    provider.call("propose-pick", { album: "recent" }),
    /desktop_photo_picker_payload_unsupported/u,
  );
  await assert.rejects(
    provider.pickLocal("photo-pick-ffffffffffffffffffffffffffffffff"),
    /desktop_photo_pick_proposal_missing_or_expired/u,
  );
  assert.equal(backend.calls, 0);
});

test("a native owner action emits metadata only and grants the JPEG exactly once", async () => {
  const { provider, backend } = makeHarness();
  const events: unknown[] = [];
  provider.subscribe((event) => events.push(event));
  const proposalId = await propose(provider);

  const metadata = await provider.pickLocal(proposalId);
  assert.equal(backend.calls, 1);
  assert.deepEqual(metadata, {
    id: "photo-grant-02020202020202020202020202020202",
    createdAt: 10_000,
    expiresAt: 310_000,
    width: 2,
    height: 3,
    sizeBytes: 4,
    mediaType: "image/jpeg",
  });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    event: "photo-selected",
    payload: { grant: metadata },
    observedAt: metadata!.createdAt,
    id: `photo-selected:${metadata!.id}`,
  });
  const serializedEvents = JSON.stringify(events);
  assert.doesNotMatch(serializedEvents, /base64|filename|path|uri|exif|location/iu);
  assert.equal(
    Object.hasOwn(
      (events[0] as unknown as { payload: { grant: Record<string, unknown> } }).payload.grant,
      "bytes",
    ),
    false,
  );

  await assert.rejects(
    provider.call("read-selection", {
      grantId: metadata!.id,
      path: "/private/photo.jpg",
    }),
    /desktop_photo_picker_payload_unsupported/u,
  );
  assert.deepEqual(await provider.call("read-selection", { grantId: metadata!.id }), {
    ...metadata,
    base64: Buffer.from(JPEG).toString("base64"),
  });
  assert.equal(provider.status().grant, null);
  await assert.rejects(
    provider.call("read-selection", { grantId: metadata!.id }),
    /desktop_photo_selection_grant_missing_or_expired/u,
  );
});

test("cancellation creates no grant/event and revokes an older selection", async () => {
  const first = makeHarness();
  const firstProposal = await propose(first.provider);
  const firstGrant = await first.provider.pickLocal(firstProposal);
  assert.ok(firstGrant);

  let cancelled = false;
  const replacementBackend: DesktopPhotoPickerBackend = {
    available: () => true,
    selectPhoto: async () => {
      cancelled = true;
      return null;
    },
  };
  // Use the same provider's backend behavior through a second proposal by replacing the method in
  // the deliberately tiny injected seam.
  Object.assign(first.backend, replacementBackend);
  const events: unknown[] = [];
  first.provider.subscribe((event) => events.push(event));
  const secondProposal = await propose(first.provider);
  assert.equal(await first.provider.pickLocal(secondProposal), null);
  assert.equal(cancelled, true);
  assert.equal(first.provider.status().grant, null);
  assert.deepEqual(events, []);
  await assert.rejects(
    first.provider.call("read-selection", { grantId: firstGrant.id }),
    /desktop_photo_selection_grant_missing_or_expired/u,
  );
});

test("rejects overbroad, malformed, oversized, and dimension-invalid backend records", async () => {
  const cases: Array<[DesktopPhotoSelection, RegExp]> = [
    [
      { ...sampleSelection(), path: "/private" } as DesktopPhotoSelection,
      /desktop_photo_picker_payload_unsupported/u,
    ],
    [
      sampleSelection({ mediaType: "image/png" as "image/jpeg" }),
      /desktop_photo_selection_media_type_invalid/u,
    ],
    [sampleSelection({ bytes: new Uint8Array([1, 2, 3, 4]) }), /content_invalid/u],
    [
      sampleSelection({ bytes: new Uint8Array(MAX_DESKTOP_PHOTO_BYTES + 1).fill(0xff) }),
      /content_invalid/u,
    ],
    [sampleSelection({ width: 0 }), /width_invalid/u],
    [sampleSelection({ height: MAX_DESKTOP_PHOTO_DIMENSION + 1 }), /height_invalid/u],
  ];

  for (const [selection, error] of cases) {
    const { provider } = makeHarness(selection);
    const proposalId = await propose(provider);
    await assert.rejects(provider.pickLocal(proposalId), error);
    assert.equal(provider.status().grant, null);
  }
});

test("proposal/grant replacement, five-minute expiry, and status callbacks are exact", async () => {
  const { provider, timer, statusChanges } = makeHarness();
  const firstProposal = await propose(provider);
  const secondProposal = await propose(provider);
  assert.notEqual(secondProposal, firstProposal);
  await assert.rejects(
    provider.pickLocal(firstProposal),
    /desktop_photo_pick_proposal_missing_or_expired/u,
  );
  timer.advance(DESKTOP_PHOTO_PICK_PROPOSAL_TTL_MS);
  assert.equal(provider.status().pendingProposal, null);
  await assert.rejects(
    provider.pickLocal(secondProposal),
    /desktop_photo_pick_proposal_missing_or_expired/u,
  );

  const thirdProposal = await propose(provider);
  const grant = await provider.pickLocal(thirdProposal);
  timer.advance(DESKTOP_PHOTO_SELECTION_GRANT_TTL_MS);
  assert.equal(provider.status().grant, null);
  await assert.rejects(
    provider.call("read-selection", { grantId: grant!.id }),
    /desktop_photo_selection_grant_missing_or_expired/u,
  );
  assert.ok(statusChanges.length >= 6);
});

test("epoch reset suppresses late native completion and dispose owns its listeners", async () => {
  let resolveSelection: (selection: DesktopPhotoSelection) => void = () => {};
  const backend: DesktopPhotoPickerBackend = {
    available: () => true,
    selectPhoto: () =>
      new Promise((resolve) => {
        resolveSelection = resolve;
      }),
  };
  let random = 0;
  const provider = new DesktopPhotoPickerProvider({
    backend,
    platform: "linux",
    secureRandomBytes: (length) => new Uint8Array(length).fill(++random),
  });
  const events: unknown[] = [];
  provider.subscribe((event) => events.push(event));
  const proposalId = await propose(provider);
  const pending = provider.pickLocal(proposalId);
  await Promise.resolve();
  provider.dispose();
  resolveSelection(sampleSelection());

  assert.equal(await pending, null);
  assert.deepEqual(events, []);
  assert.equal(provider.status().grant, null);
  assert.equal(await provider.available(), false);
  await assert.rejects(provider.call("status", {}), /desktop_photo_picker_disposed/u);
  await assert.rejects(provider.pickLocal(proposalId), /desktop_photo_picker_disposed/u);

  const nextProvider = new DesktopPhotoPickerProvider({
    backend: {
      available: () => true,
      selectPhoto: async () => sampleSelection(),
    },
    platform: "linux",
    secureRandomBytes: (length) => new Uint8Array(length).fill(++random),
  });
  const nextProposal = await propose(nextProvider);
  const nextGrant = await nextProvider.pickLocal(nextProposal);
  assert.ok(nextGrant);
  // A fresh provider serves the next owner session; the disposed session's subscriber stays gone.
  assert.deepEqual(events, []);
  nextProvider.dispose();
});

test("a replacement request cannot open a second native dialog while the first is resolving", async () => {
  const resolvers: Array<(selection: DesktopPhotoSelection | null) => void> = [];
  let calls = 0;
  const provider = new DesktopPhotoPickerProvider({
    backend: {
      available: () => true,
      selectPhoto: () => {
        calls += 1;
        return new Promise((resolve) => resolvers.push(resolve));
      },
    },
    platform: "windows",
  });

  const firstProposal = await propose(provider);
  const firstPick = provider.pickLocal(firstProposal);
  await Promise.resolve();
  assert.equal(provider.status().pickerBusy, true);
  assert.equal(calls, 1);

  const replacementProposal = await propose(provider);
  await assert.rejects(provider.pickLocal(replacementProposal), /desktop_photo_picker_busy/u);
  assert.equal(calls, 1);

  resolvers[0]!(sampleSelection());
  assert.equal(await firstPick, null);
  assert.equal(provider.status().pickerBusy, false);

  const replacementPick = provider.pickLocal(replacementProposal);
  await Promise.resolve();
  assert.equal(calls, 2);
  resolvers[1]!(sampleSelection());
  assert.ok(await replacementPick);
});

test("the host-session bridge renews terminal providers without overlapping a retired dialog", async () => {
  let resolveSelection: (selection: DesktopPhotoSelection | null) => void = () => {};
  let calls = 0;
  const bridge = new DesktopPhotoPickerSessionBridge({
    backend: {
      available: () => true,
      selectPhoto: () => {
        calls += 1;
        return new Promise((resolve) => {
          resolveSelection = resolve;
        });
      },
    },
    platform: "macos",
  });

  const firstProposal = await propose(bridge);
  const retiredPick = bridge.pickLocal(firstProposal);
  await Promise.resolve();
  assert.equal(bridge.status().pickerBusy, true);
  bridge.dispose();

  const nextProposal = await propose(bridge);
  await assert.rejects(bridge.pickLocal(nextProposal), /desktop_photo_picker_busy/u);
  assert.equal(calls, 1);
  resolveSelection(null);
  assert.equal(await retiredPick, null);
  assert.equal(bridge.status().pickerBusy, false);
});

test("rerasterization strips container metadata and enforces JPEG byte/dimension bounds", async () => {
  const source = await sharp({
    create: {
      width: 2_500,
      height: 1_250,
      channels: 4,
      background: { r: 20, g: 80, b: 160, alpha: 0.5 },
    },
  })
    .png()
    .withMetadata({
      orientation: 6,
      exif: {
        IFD0: {
          Copyright: "private owner metadata",
        },
      },
    })
    .toBuffer();

  const selected = await rerasterizeDesktopPhoto(source);
  assert.equal(selected.mediaType, "image/jpeg");
  assert.ok(selected.bytes.byteLength <= MAX_DESKTOP_PHOTO_BYTES);
  assert.ok(selected.width <= MAX_DESKTOP_PHOTO_DIMENSION);
  assert.ok(selected.height <= MAX_DESKTOP_PHOTO_DIMENSION);
  assert.equal(selected.bytes[0], 0xff);
  assert.equal(selected.bytes[1], 0xd8);
  assert.equal(selected.bytes.at(-2), 0xff);
  assert.equal(selected.bytes.at(-1), 0xd9);

  const metadata = await sharp(selected.bytes).metadata();
  assert.equal(metadata.format, "jpeg");
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.xmp, undefined);
  assert.equal(metadata.iptc, undefined);
  assert.equal(metadata.icc, undefined);
  assert.equal(metadata.orientation, undefined);
});

test("rerasterization fails closed for empty, oversized, or undecodable input", async () => {
  await assert.rejects(
    rerasterizeDesktopPhoto(new Uint8Array()),
    /desktop_photo_source_size_invalid/u,
  );
  await assert.rejects(
    rerasterizeDesktopPhoto(new Uint8Array(64 * 1_024 * 1_024 + 1)),
    /desktop_photo_source_size_invalid/u,
  );
  await assert.rejects(
    rerasterizeDesktopPhoto(new TextEncoder().encode("not an image")),
    /desktop_photo_decode_failed/u,
  );
});

test("Electron adapter keeps the selected path inside a single-file rerasterization seam", async () => {
  const source = await readFile(new URL("./electron-photo-picker.ts", import.meta.url), "utf8");
  assert.match(source, /properties:\s*\["openFile"\]/u);
  assert.doesNotMatch(source, /multiSelections/u);
  assert.match(source, /rerasterizeDesktopPhoto\(source\)/u);
  assert.doesNotMatch(source, /return\s+result\.filePaths/u);
  assert.doesNotMatch(source, /securityScopedBookmarks:\s*true/u);
});
