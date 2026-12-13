import type { EdgeIntegrationEvent } from "@commandagi/host-core";
import {
  MAX_NEARBY_HARDWARE_CAPABILITIES,
  MAX_NEARBY_HARDWARE_VALUE_BYTES,
  MobileNearbyHardwareShim,
  NEARBY_HARDWARE_SESSION_TTL_MS,
  NearbyHardwareController,
  type NearbyHardwareAdapter,
  type NearbyHardwareLocalConnection,
  type NearbyHardwareSessionLossReason,
} from "./nearbyHardware";

class FakeAdapter implements NearbyHardwareAdapter {
  supported = true;
  permitted = true;
  isConnected = true;
  readValue = new Uint8Array([1, 2, 3]);
  readGate: Promise<void> | null = null;
  readError: Error | null = null;
  monitorError: Error | null = null;
  lossListener: ((reason: NearbyHardwareSessionLossReason) => void) | null = null;
  notificationListener: ((value: Uint8Array) => void) | null = null;
  readonly embodiment = { nativeEmbodimentId: "AA:BB:CC:DD:EE:FF", name: "Secret Sensor" };
  readonly readable = { uuid: "raw-readable-uuid" };
  readonly notifiable = { uuid: "raw-notifiable-uuid" };
  readonly disconnect = jest.fn(async () => {
    this.isConnected = false;
  });
  readonly stopMonitor = jest.fn();
  readonly available = jest.fn(async () => this.supported);
  readonly permissionGranted = jest.fn(async () => this.permitted);
  readonly connected = jest.fn(async () => this.isConnected);
  readonly scanFromForeground = jest.fn(async () => [
    { embodimentId: "AA:BB:CC:DD:EE:FF", name: "Secret Sensor", rssi: -47 },
  ]);
  readonly inspectFromForeground = jest.fn(async (embodimentId: string) => ({
    embodimentId,
    characteristics: [
      {
        selectionId: "local-selection-1",
        serviceUuid: "raw-service-uuid",
        characteristicUuid: "raw-readable-uuid",
        readable: true,
        notifiable: false,
      },
      {
        selectionId: "local-selection-2",
        serviceUuid: "raw-service-uuid",
        characteristicUuid: "raw-notifiable-uuid",
        readable: false,
        notifiable: true,
      },
    ],
  }));
  readonly connectFromForeground = jest.fn(
    async (_embodimentId: string, _selectionIds: readonly string[]) => {
      this.isConnected = true;
      return this.selection();
    },
  );
  readonly cancelLocalOperations = jest.fn(async () => {});
  readonly read = jest.fn(async () => {
    if (this.readError) throw this.readError;
    if (this.readGate) await this.readGate;
    return this.readValue;
  });
  readonly monitor = jest.fn(
    async (_embodiment: object, _characteristic: object, listener: (value: Uint8Array) => void) => {
      if (this.monitorError) throw this.monitorError;
      this.notificationListener = listener;
      return this.stopMonitor;
    },
  );

  subscribeSessionLoss(
    _embodiment: object,
    listener: (reason: NearbyHardwareSessionLossReason) => void,
  ): () => void {
    this.lossListener = listener;
    return () => {
      this.lossListener = null;
    };
  }

  selection(): NearbyHardwareLocalConnection {
    return {
      embodiment: this.embodiment,
      characteristics: [
        { handle: this.readable, readable: true, notifiable: false },
        { handle: this.notifiable, readable: false, notifiable: true },
      ],
    };
  }
}

const liveControllers: NearbyHardwareController[] = [];

function makeController(adapter = new FakeAdapter(), now: () => number = Date.now) {
  let randomCounter = 0;
  const controller = new NearbyHardwareController(adapter, {
    now,
    secureRandomBytes: (length) => {
      randomCounter += 1;
      return new Uint8Array(length).fill(randomCounter);
    },
  });
  controller.setForeground(true);
  liveControllers.push(controller);
  return { adapter, controller };
}

describe("MobileNearbyHardwareShim", () => {
  afterEach(async () => {
    await Promise.all(liveControllers.splice(0).map((controller) => controller.disconnect()));
    jest.useRealTimers();
  });

  it("publishes the exact read-only provider identity and rejects remote pairing", async () => {
    const { controller } = makeController();
    const provider = new MobileNearbyHardwareShim(controller);

    expect([provider.id, provider.shim, provider.events]).toEqual([
      "nearby-hardware",
      "hardware/mobile-ble-read-session",
      ["embodiment-data"],
    ]);
    await expect(provider.call("pair", {})).rejects.toThrow("user_initiated_operation_required");
    await expect(provider.call("discover", {})).rejects.toThrow(
      "unsupported_nearby_hardware_operation",
    );
    await expect(provider.call("write", {})).rejects.toThrow(
      "unsupported_nearby_hardware_operation",
    );
  });

  it("keeps discovery identifiers local and exposes only opaque grants to the provider", async () => {
    const { controller } = makeController();
    const provider = new MobileNearbyHardwareShim(controller);

    const candidates = await controller.scanFromForeground();
    const inspection = await controller.inspectFromForeground(candidates[0].embodimentId);
    expect(inspection.characteristics[0].serviceUuid).toBe("raw-service-uuid");

    const localStatus = await controller.connectFromForeground(
      candidates[0].embodimentId,
      inspection.characteristics.map(({ selectionId }) => selectionId),
    );
    expect(localStatus.session?.capabilities).toHaveLength(2);
    expect(localStatus.session?.sessionId).toMatch(/^ble-session-[a-f0-9]{32}$/u);
    expect(localStatus.session?.capabilities[0].capabilityId).toMatch(/^ble-cap-[a-f0-9]{32}$/u);

    const cloudStatus = await provider.call("status", {});
    const serialized = JSON.stringify(cloudStatus);
    expect(cloudStatus).toMatchObject({
      maxCapabilities: MAX_NEARBY_HARDWARE_CAPABILITIES,
      maxSessionMs: NEARBY_HARDWARE_SESSION_TTL_MS,
      maxValueBytes: MAX_NEARBY_HARDWARE_VALUE_BYTES,
      maxEventsPerSecond: 10,
      session: { capabilityCount: 2 },
    });
    expect(serialized).not.toMatch(
      /AA:BB|Secret Sensor|raw-service|raw-readable|raw-notifiable|embodimentId|rssi|uuid/iu,
    );
    expect(cloudStatus).toEqual(localStatus);
  });

  it("requires foreground owner presence and limits selected capabilities", async () => {
    const { adapter, controller } = makeController();
    controller.setForeground(false);
    await expect(controller.scanFromForeground()).rejects.toThrow("nearby_hardware_not_foreground");
    await expect(controller.startOwnerPresentSession(adapter.selection())).rejects.toThrow(
      "nearby_hardware_not_foreground",
    );

    controller.setForeground(true);
    await expect(
      controller.startOwnerPresentSession({
        embodiment: adapter.embodiment,
        characteristics: Array.from(
          { length: MAX_NEARBY_HARDWARE_CAPABILITIES + 1 },
          (_, index) => ({
            handle: { index },
            readable: true,
            notifiable: false,
          }),
        ),
      }),
    ).rejects.toThrow("nearby_hardware_selection_invalid");
    await expect(
      controller.startOwnerPresentSession({
        embodiment: adapter.embodiment,
        characteristics: [{ handle: {}, readable: false, notifiable: false }],
      }),
    ).rejects.toThrow("nearby_hardware_selection_invalid");
  });

  it("accepts exact read arguments, returns bounded base64, and hides native failures", async () => {
    const { adapter, controller } = makeController();
    const provider = new MobileNearbyHardwareShim(controller);
    const session = await controller.startOwnerPresentSession(adapter.selection());
    const readable = session.capabilities.find(({ readable }) => readable)!;

    await expect(provider.call("read", {})).rejects.toThrow("nearby_hardware_arguments_invalid");
    await expect(
      provider.call("read", { capabilityId: readable.capabilityId, extra: true }),
    ).rejects.toThrow("nearby_hardware_arguments_invalid");
    await expect(provider.call("read", { capabilityId: readable.capabilityId })).resolves.toEqual({
      capabilityId: readable.capabilityId,
      encoding: "base64",
      observedAt: expect.any(Number),
      sizeBytes: 3,
      valueBase64: "AQID",
    });
    expect([...adapter.readValue]).toEqual([0, 0, 0]);

    adapter.readValue = new Uint8Array(MAX_NEARBY_HARDWARE_VALUE_BYTES + 1);
    await expect(provider.call("read", { capabilityId: readable.capabilityId })).rejects.toThrow(
      "nearby_hardware_value_too_large",
    );

    adapter.readValue = new Uint8Array([1]);
    adapter.readError = new Error("native id AA:BB raw-readable-uuid");
    await expect(provider.call("read", { capabilityId: readable.capabilityId })).rejects.toThrow(
      "nearby_hardware_read_failed",
    );
  });

  it("revalidates lifecycle authority after an in-flight native read", async () => {
    const { adapter, controller } = makeController();
    const session = await controller.startOwnerPresentSession(adapter.selection());
    const readable = session.capabilities.find((capability) => capability.readable)!;
    let releaseRead!: () => void;
    adapter.readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });

    const pending = controller.read(readable.capabilityId);
    while (adapter.read.mock.calls.length === 0) await Promise.resolve();
    controller.setForeground(false);
    releaseRead();

    await expect(pending).rejects.toThrow("nearby_hardware_session_not_active");
    expect([...adapter.readValue]).toEqual([0, 0, 0]);
  });

  it("checks grant membership and characteristic permissions on every data operation", async () => {
    const { adapter, controller } = makeController();
    const provider = new MobileNearbyHardwareShim(controller);
    const session = await controller.startOwnerPresentSession(adapter.selection());
    const readable = session.capabilities.find((capability) => capability.readable)!;
    const notifiable = session.capabilities.find((capability) => capability.notifiable)!;

    await expect(controller.read(notifiable.capabilityId)).rejects.toThrow(
      "nearby_hardware_capability_not_readable",
    );
    await expect(controller.setStreaming(readable.capabilityId, true)).rejects.toThrow(
      "nearby_hardware_capability_not_notifiable",
    );
    await expect(
      provider.call("read", { capabilityId: "ble-cap-ffffffffffffffffffffffffffffffff" }),
    ).rejects.toThrow("nearby_hardware_capability_not_found");
    await expect(provider.call("read", { capabilityId: session.sessionId })).rejects.toThrow(
      "nearby_hardware_capability_id_invalid",
    );
    await expect(
      provider.call("stream", { capabilityId: notifiable.capabilityId, enabled: "yes" }),
    ).rejects.toThrow("nearby_hardware_stream_enabled_invalid");

    adapter.permitted = false;
    await expect(controller.read(readable.capabilityId)).rejects.toThrow(
      "nearby_hardware_permission_required",
    );
    expect((await controller.status()).session).toBeNull();
  });

  it("coalesces notifications to ten events per second with monotonic sequence numbers", async () => {
    jest.useFakeTimers();
    let now = 1_000;
    const { adapter, controller } = makeController(new FakeAdapter(), () => now);
    const provider = new MobileNearbyHardwareShim(controller);
    const events: EdgeIntegrationEvent[] = [];
    provider.subscribe((event) => events.push(event));
    const session = await controller.startOwnerPresentSession(adapter.selection());
    const notifiable = session.capabilities.find(({ notifiable }) => notifiable)!;

    await provider.call("stream", {
      capabilityId: notifiable.capabilityId,
      enabled: true,
    });
    adapter.notificationListener?.(new Uint8Array([1]));
    adapter.notificationListener?.(new Uint8Array([2]));
    adapter.notificationListener?.(new Uint8Array([3]));
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ sequence: 1, valueBase64: "AQ==" });

    now += 100;
    await jest.advanceTimersByTimeAsync(100);
    expect(events).toHaveLength(2);
    expect(events[1].payload).toMatchObject({ sequence: 2, valueBase64: "Aw==" });

    adapter.notificationListener?.(new Uint8Array(MAX_NEARBY_HARDWARE_VALUE_BYTES + 1));
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toMatch(
      /AA:BB|Secret Sensor|raw-service|raw-readable|raw-notifiable|embodimentId|rssi|uuid/iu,
    );
  });

  it("clears monitors and grants on remote disconnect and lifecycle loss", async () => {
    const { adapter, controller } = makeController();
    const provider = new MobileNearbyHardwareShim(controller);
    let session = await controller.startOwnerPresentSession(adapter.selection());
    const notifiable = session.capabilities.find(({ notifiable }) => notifiable)!;
    await provider.call("stream", {
      capabilityId: notifiable.capabilityId,
      enabled: true,
    });

    await expect(provider.call("disconnect", {})).resolves.toMatchObject({ session: null });
    expect(adapter.stopMonitor).toHaveBeenCalledTimes(1);
    expect(adapter.disconnect).toHaveBeenCalled();
    await expect(
      provider.call("read", { capabilityId: session.capabilities[0].capabilityId }),
    ).rejects.toThrow("nearby_hardware_session_not_active");

    adapter.isConnected = true;
    session = await controller.startOwnerPresentSession(adapter.selection());
    adapter.lossListener?.("permission-revoked");
    expect((await controller.status()).session).toBeNull();
    await expect(controller.read(session.capabilities[0].capabilityId)).rejects.toThrow(
      "nearby_hardware_session_not_active",
    );
  });

  it("expires in memory at thirty minutes and revokes on background", async () => {
    jest.useFakeTimers();
    let now = 10_000;
    const { adapter, controller } = makeController(new FakeAdapter(), () => now);
    const session = await controller.startOwnerPresentSession(adapter.selection());
    expect(session.expiresAt - session.createdAt).toBe(NEARBY_HARDWARE_SESSION_TTL_MS);

    now += NEARBY_HARDWARE_SESSION_TTL_MS;
    await expect(controller.read(session.capabilities[0].capabilityId)).rejects.toThrow(
      "nearby_hardware_session_expired",
    );
    expect((await controller.status()).session).toBeNull();

    adapter.isConnected = true;
    await controller.startOwnerPresentSession(adapter.selection());
    controller.setForeground(false);
    expect(adapter.cancelLocalOperations).toHaveBeenCalled();
    expect((await controller.status()).session).toBeNull();
  });
});
