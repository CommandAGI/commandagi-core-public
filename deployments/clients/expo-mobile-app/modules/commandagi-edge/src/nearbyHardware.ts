import type { EdgeIntegrationEvent, EdgeIntegrationProvider } from "@commandagi/host-core";

export const NEARBY_HARDWARE_SESSION_TTL_MS = 30 * 60 * 1_000;
export const MAX_NEARBY_HARDWARE_CAPABILITIES = 8;
export const MAX_NEARBY_HARDWARE_VALUE_BYTES = 8_192;
export const MAX_NEARBY_HARDWARE_EVENTS_PER_SECOND = 10;

const NOTIFICATION_INTERVAL_MS = 1_000 / MAX_NEARBY_HARDWARE_EVENTS_PER_SECOND;
const MAX_LOCAL_IDENTIFIER_LENGTH = 512;

type MaybePromise<T> = T | Promise<T>;

/**
 * These records are only for the visible, owner-operated mobile UI. They must never be returned by
 * MobileNearbyHardwareShim or included in analytics because they can contain OS embodiment identifiers,
 * names, signal strength, and GATT UUIDs.
 */
export interface NearbyHardwareLocalCandidate {
  embodimentId: string;
  name: string | null;
  rssi: number | null;
}

export interface NearbyHardwareLocalCharacteristic {
  selectionId: string;
  serviceUuid: string;
  characteristicUuid: string;
  readable: boolean;
  notifiable: boolean;
}

export interface NearbyHardwareLocalInspection {
  embodimentId: string;
  characteristics: NearbyHardwareLocalCharacteristic[];
}

export interface NearbyHardwareSelectedCharacteristic {
  /** Adapter-private characteristic object. Never crosses the provider boundary. */
  handle: object;
  readable: boolean;
  notifiable: boolean;
}

export interface NearbyHardwareLocalConnection {
  /** Adapter-private connected-embodiment object. Never crosses the provider boundary. */
  embodiment: object;
  characteristics: NearbyHardwareSelectedCharacteristic[];
}

export type NearbyHardwareSessionLossReason =
  | "bluetooth-unavailable"
  | "permission-revoked"
  | "disconnected";

/**
 * Native BLE lives behind this interface so session/capability policy is testable without loading a
 * native module. scan/inspect/connect are local-only entry points; provider calls use only the opaque
 * embodiment and characteristic handles returned by connectFromForeground.
 */
export interface NearbyHardwareAdapter {
  available(): MaybePromise<boolean>;
  permissionGranted(): MaybePromise<boolean>;
  scanFromForeground(): Promise<NearbyHardwareLocalCandidate[]>;
  inspectFromForeground(embodimentId: string): Promise<NearbyHardwareLocalInspection>;
  connectFromForeground(
    embodimentId: string,
    selectionIds: readonly string[],
  ): Promise<NearbyHardwareLocalConnection>;
  /** Cancel an in-flight local scan/inspection when the visible app leaves the foreground. */
  cancelLocalOperations?(): MaybePromise<void>;
  connected(embodiment: object): MaybePromise<boolean>;
  read(embodiment: object, characteristic: object): Promise<Uint8Array>;
  monitor(
    embodiment: object,
    characteristic: object,
    listener: (value: Uint8Array) => void,
  ): MaybePromise<() => void>;
  disconnect(embodiment: object): MaybePromise<void>;
  subscribeSessionLoss?(
    embodiment: object,
    listener: (reason: NearbyHardwareSessionLossReason) => void,
  ): () => void;
}

export interface NearbyHardwareCapabilityStatus {
  capabilityId: string;
  readable: boolean;
  notifiable: boolean;
  streaming: boolean;
}

export interface NearbyHardwareSessionStatus {
  sessionId: string;
  createdAt: number;
  expiresAt: number;
  capabilityCount: number;
  capabilities: NearbyHardwareCapabilityStatus[];
}

export interface NearbyHardwareStatus {
  provider: "mobile-ble-read-session";
  platformSupported: boolean;
  permissionGranted: boolean;
  foreground: boolean;
  maxCapabilities: number;
  maxSessionMs: number;
  maxValueBytes: number;
  maxEventsPerSecond: number;
  session: NearbyHardwareSessionStatus | null;
}

export interface NearbyHardwareControllerOptions {
  secureRandomBytes?: (length: number) => Uint8Array;
  now?: () => number;
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

interface CapabilityGrant extends NearbyHardwareCapabilityStatus {
  handle: object;
  stopMonitor: (() => void) | null;
}

interface ActiveSession {
  sessionId: string;
  embodiment: object;
  createdAt: number;
  expiresAt: number;
  capabilities: Map<string, CapabilityGrant>;
  expiryTimer: ReturnType<typeof setTimeout>;
  stopLossSubscription: (() => void) | null;
  lastEventAt: number;
  nextSequence: number;
  pendingNotification: { capabilityId: string; value: Uint8Array } | null;
  notificationTimer: ReturnType<typeof setTimeout> | null;
}

/** Process-memory, read-only BLE authority created by an explicit foreground owner selection. */
export class NearbyHardwareController {
  private foreground = false;
  private session: ActiveSession | null = null;
  private readonly listeners = new Set<(event: EdgeIntegrationEvent) => void>();
  private readonly now: () => number;
  private readonly secureRandomBytes: (length: number) => Uint8Array;
  private readonly setTimer: (
    callback: () => void,
    delayMs: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void;

  constructor(
    readonly adapter: NearbyHardwareAdapter,
    options: NearbyHardwareControllerOptions = {},
  ) {
    const clock = options.now ?? Date.now;
    this.now = () => {
      const value = clock();
      return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
    };
    this.secureRandomBytes = options.secureRandomBytes ?? defaultSecureRandomBytes;
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
  }

  setForeground(active: boolean): void {
    this.foreground = active;
    if (!active) {
      try {
        void Promise.resolve(this.adapter.cancelLocalOperations?.()).catch(() => {});
      } catch {
        // Foreground revocation remains effective if native local-flow cleanup throws.
      }
      this.clearSession(true);
    }
  }

  async available(): Promise<boolean> {
    try {
      return (await this.adapter.available()) === true;
    } catch {
      return false;
    }
  }

  async status(): Promise<NearbyHardwareStatus> {
    const platformSupported = await this.available();
    const permissionGranted = platformSupported ? await this.safePermissionProbe() : false;
    await this.refreshSession(platformSupported, permissionGranted);
    return {
      provider: "mobile-ble-read-session",
      platformSupported,
      permissionGranted,
      foreground: this.foreground,
      maxCapabilities: MAX_NEARBY_HARDWARE_CAPABILITIES,
      maxSessionMs: NEARBY_HARDWARE_SESSION_TTL_MS,
      maxValueBytes: MAX_NEARBY_HARDWARE_VALUE_BYTES,
      maxEventsPerSecond: MAX_NEARBY_HARDWARE_EVENTS_PER_SECOND,
      session: this.sessionMetadata(),
    };
  }

  /** Must only be called by a visible foreground scan gesture. */
  async scanFromForeground(): Promise<NearbyHardwareLocalCandidate[]> {
    this.requireForeground();
    try {
      const candidates = await this.adapter.scanFromForeground();
      this.requireForeground();
      return normalizeCandidates(candidates);
    } catch (error) {
      if (fixedError(error, "nearby_hardware_not_foreground")) throw error;
      throw new Error("nearby_hardware_scan_failed");
    }
  }

  /** Must only be called by a visible foreground selection flow. */
  async inspectFromForeground(embodimentId: string): Promise<NearbyHardwareLocalInspection> {
    this.requireForeground();
    const safeEmbodimentId = localIdentifier(embodimentId, "nearby_hardware_embodiment_id_invalid");
    try {
      const inspection = await this.adapter.inspectFromForeground(safeEmbodimentId);
      this.requireForeground();
      return normalizeInspection(inspection);
    } catch (error) {
      if (fixedError(error, "nearby_hardware_not_foreground")) throw error;
      throw new Error("nearby_hardware_inspection_failed");
    }
  }

  /**
   * Connects the locally selected embodiment and mints unguessable, memory-only grants for at most eight
   * owner-selected readable/notifiable characteristics.
   */
  async connectFromForeground(
    embodimentId: string,
    selectionIds: readonly string[],
  ): Promise<NearbyHardwareStatus> {
    this.requireForeground();
    const safeEmbodimentId = localIdentifier(embodimentId, "nearby_hardware_embodiment_id_invalid");
    const safeSelectionIds = normalizeSelectionIds(selectionIds);
    await this.disconnect();
    let selected: NearbyHardwareLocalConnection;
    try {
      selected = await this.adapter.connectFromForeground(safeEmbodimentId, safeSelectionIds);
    } catch {
      throw new Error("nearby_hardware_connect_failed");
    }
    await this.startOwnerPresentSession(selected);
    return this.status();
  }

  /**
   * Lower-level owner-present seam for native adapters which already hold a connected embodiment and the
   * selected characteristic handles.
   */
  async startOwnerPresentSession(
    selected: NearbyHardwareLocalConnection,
  ): Promise<NearbyHardwareSessionStatus> {
    this.requireForeground();
    try {
      validateLocalConnection(selected);
      if (this.session?.embodiment === selected.embodiment) this.clearSession(false);
      else if (this.session) await this.disconnect();
      if (!(await this.available())) throw new Error("nearby_hardware_unavailable");
      if (!(await this.safePermissionProbe())) {
        throw new Error("nearby_hardware_permission_required");
      }
      if (!(await this.safeConnectedProbe(selected.embodiment))) {
        throw new Error("nearby_hardware_disconnected");
      }

      const createdAt = this.now();
      const capabilities = new Map<string, CapabilityGrant>();
      const issuedIds = new Set<string>();
      for (const characteristic of selected.characteristics) {
        const capabilityId = this.mintUniqueId("ble-cap", issuedIds);
        issuedIds.add(capabilityId);
        capabilities.set(capabilityId, {
          capabilityId,
          readable: characteristic.readable,
          notifiable: characteristic.notifiable,
          streaming: false,
          handle: characteristic.handle,
          stopMonitor: null,
        });
      }
      const sessionId = this.mintUniqueId("ble-session", issuedIds);
      const session: ActiveSession = {
        sessionId,
        embodiment: selected.embodiment,
        createdAt,
        expiresAt: createdAt + NEARBY_HARDWARE_SESSION_TTL_MS,
        capabilities,
        expiryTimer: this.setTimer(() => this.clearSession(true), NEARBY_HARDWARE_SESSION_TTL_MS),
        stopLossSubscription: null,
        lastEventAt: Number.NEGATIVE_INFINITY,
        nextSequence: 1,
        pendingNotification: null,
        notificationTimer: null,
      };
      this.session = session;
      if (this.adapter.subscribeSessionLoss) {
        const stopLossSubscription = this.adapter.subscribeSessionLoss(selected.embodiment, () =>
          this.clearSession(false),
        );
        if (typeof stopLossSubscription !== "function") {
          throw new Error("nearby_hardware_connect_failed");
        }
        session.stopLossSubscription = stopLossSubscription;
      }
      return this.sessionMetadata()!;
    } catch (error) {
      if (isObjectHandle(selected?.embodiment)) {
        try {
          await this.adapter.disconnect(selected.embodiment);
        } catch {
          // Failed authorization must still leave no controller grant.
        }
      }
      this.clearSession(false);
      if (
        error instanceof Error &&
        /^nearby_hardware_(?:selection_invalid|unavailable|permission_required|disconnected|secure_random_unavailable)$/u.test(
          error.message,
        )
      ) {
        throw error;
      }
      throw new Error("nearby_hardware_connect_failed");
    }
  }

  async read(capabilityId: string): Promise<{
    capabilityId: string;
    encoding: "base64";
    observedAt: number;
    sizeBytes: number;
    valueBase64: string;
  }> {
    const { session, capability } = await this.requireCapability(capabilityId);
    if (!capability.readable) throw new Error("nearby_hardware_capability_not_readable");
    let value: Uint8Array;
    try {
      value = await this.adapter.read(session.embodiment, capability.handle);
    } catch {
      throw new Error("nearby_hardware_read_failed");
    }
    try {
      // The app can background, the grant can expire, or radio permission can disappear while the
      // native read is in flight. Revalidate before releasing the selected bytes.
      await this.assertActiveSession();
      if (this.session !== session || session.capabilities.get(capabilityId) !== capability) {
        throw new Error("nearby_hardware_session_not_active");
      }
      const bytes = boundedBytes(value);
      return {
        capabilityId,
        encoding: "base64",
        observedAt: this.now(),
        sizeBytes: bytes.byteLength,
        valueBase64: bytesToBase64(bytes),
      };
    } finally {
      value.fill(0);
    }
  }

  async setStreaming(
    capabilityId: string,
    enabled: boolean,
  ): Promise<NearbyHardwareCapabilityStatus> {
    const { session, capability } = await this.requireCapability(capabilityId);
    if (enabled && !capability.notifiable) {
      throw new Error("nearby_hardware_capability_not_notifiable");
    }
    if (enabled === capability.streaming) return capabilityMetadata(capability);
    if (!enabled) {
      this.dropPendingNotification(session, capability.capabilityId);
      this.stopCapabilityMonitor(capability);
      return capabilityMetadata(capability);
    }
    try {
      const stop = await this.adapter.monitor(session.embodiment, capability.handle, (value) => {
        this.queueNotification(session.sessionId, capability.capabilityId, value);
      });
      if (typeof stop !== "function") throw new Error("nearby_hardware_stream_failed");
      if (this.session !== session) {
        safeCall(stop);
        throw new Error("nearby_hardware_session_not_active");
      }
      capability.stopMonitor = stop;
      capability.streaming = true;
      return capabilityMetadata(capability);
    } catch (error) {
      if (fixedError(error, "nearby_hardware_session_not_active")) throw error;
      throw new Error("nearby_hardware_stream_failed");
    }
  }

  async disconnect(): Promise<NearbyHardwareStatus> {
    const embodiment = this.session?.embodiment ?? null;
    this.clearSession(false);
    if (embodiment) {
      try {
        await this.adapter.disconnect(embodiment);
      } catch {
        // Disconnect is revocation: local grants remain gone even if the radio call fails.
      }
    }
    return this.status();
  }

  handleBluetoothUnavailable(): void {
    this.clearSession(true);
  }

  handlePermissionRevoked(): void {
    this.clearSession(true);
  }

  handleEmbodimentDisconnected(): void {
    this.clearSession(false);
  }

  subscribe(listener: (event: EdgeIntegrationEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async requireCapability(
    capabilityId: string,
  ): Promise<{ session: ActiveSession; capability: CapabilityGrant }> {
    const safeCapabilityId = opaqueIdentifier(capabilityId);
    await this.assertActiveSession();
    const session = this.session;
    if (!session) throw new Error("nearby_hardware_session_not_active");
    const capability = session.capabilities.get(safeCapabilityId);
    if (!capability) throw new Error("nearby_hardware_capability_not_found");
    return { session, capability };
  }

  private async assertActiveSession(): Promise<void> {
    const session = this.session;
    if (!session) throw new Error("nearby_hardware_session_not_active");
    if (!this.foreground) {
      this.clearSession(true);
      throw new Error("nearby_hardware_not_foreground");
    }
    if (this.now() >= session.expiresAt) {
      this.clearSession(true);
      throw new Error("nearby_hardware_session_expired");
    }
    if (!(await this.available())) {
      this.clearSession(true);
      throw new Error("nearby_hardware_unavailable");
    }
    if (!(await this.safePermissionProbe())) {
      this.clearSession(true);
      throw new Error("nearby_hardware_permission_required");
    }
    if (!(await this.safeConnectedProbe(session.embodiment))) {
      this.clearSession(false);
      throw new Error("nearby_hardware_disconnected");
    }
  }

  private async refreshSession(
    platformSupported: boolean,
    permissionGranted: boolean,
  ): Promise<void> {
    const session = this.session;
    if (!session) return;
    if (
      !this.foreground ||
      this.now() >= session.expiresAt ||
      !platformSupported ||
      !permissionGranted ||
      !(await this.safeConnectedProbe(session.embodiment))
    ) {
      this.clearSession(true);
    }
  }

  private async safePermissionProbe(): Promise<boolean> {
    try {
      return (await this.adapter.permissionGranted()) === true;
    } catch {
      return false;
    }
  }

  private async safeConnectedProbe(embodiment: object): Promise<boolean> {
    try {
      return (await this.adapter.connected(embodiment)) === true;
    } catch {
      return false;
    }
  }

  private queueNotification(sessionId: string, capabilityId: string, value: Uint8Array): void {
    const session = this.session;
    if (
      !session ||
      session.sessionId !== sessionId ||
      !this.foreground ||
      this.now() >= session.expiresAt ||
      !session.capabilities.has(capabilityId)
    ) {
      if (session && this.now() >= session.expiresAt) this.clearSession(true);
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = boundedBytes(value).slice();
    } catch {
      return;
    }
    if (this.now() - session.lastEventAt >= NOTIFICATION_INTERVAL_MS) {
      this.emitNotification(session, capabilityId, bytes);
      return;
    }
    if (session.pendingNotification) session.pendingNotification.value.fill(0);
    session.pendingNotification = { capabilityId, value: bytes };
    if (session.notificationTimer) return;
    const delay = Math.max(0, NOTIFICATION_INTERVAL_MS - (this.now() - session.lastEventAt));
    session.notificationTimer = this.setTimer(() => {
      void this.flushPendingNotification(sessionId);
    }, delay);
  }

  private async flushPendingNotification(sessionId: string): Promise<void> {
    const session = this.session;
    if (!session || session.sessionId !== sessionId) return;
    session.notificationTimer = null;
    const pending = session.pendingNotification;
    session.pendingNotification = null;
    if (!pending) return;
    try {
      await this.assertActiveSession();
      if (this.session !== session) return;
      this.emitNotification(session, pending.capabilityId, pending.value);
    } catch {
      pending.value.fill(0);
    }
  }

  private emitNotification(session: ActiveSession, capabilityId: string, value: Uint8Array): void {
    session.lastEventAt = this.now();
    const sequence = session.nextSequence++;
    const event: EdgeIntegrationEvent = {
      event: "embodiment-data",
      payload: {
        sessionId: session.sessionId,
        capabilityId,
        sequence,
        encoding: "base64",
        sizeBytes: value.byteLength,
        valueBase64: bytesToBase64(value),
      },
      observedAt: session.lastEventAt,
      id: `${session.sessionId}:${sequence}`,
    };
    value.fill(0);
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A consumer cannot interrupt or retain controller state.
      }
    }
  }

  private sessionMetadata(): NearbyHardwareSessionStatus | null {
    const session = this.session;
    if (!session) return null;
    return {
      sessionId: session.sessionId,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      capabilityCount: session.capabilities.size,
      capabilities: [...session.capabilities.values()].map(capabilityMetadata),
    };
  }

  private clearSession(disconnectEmbodiment: boolean): void {
    const session = this.session;
    if (!session) return;
    this.session = null;
    this.clearTimer(session.expiryTimer);
    if (session.notificationTimer) this.clearTimer(session.notificationTimer);
    if (session.pendingNotification) session.pendingNotification.value.fill(0);
    for (const capability of session.capabilities.values()) this.stopCapabilityMonitor(capability);
    safeCall(session.stopLossSubscription);
    session.capabilities.clear();
    if (disconnectEmbodiment) {
      try {
        void Promise.resolve(this.adapter.disconnect(session.embodiment)).catch(() => {});
      } catch {
        // Revocation remains successful if native disconnect throws synchronously.
      }
    }
  }

  private dropPendingNotification(session: ActiveSession, capabilityId: string): void {
    if (session.pendingNotification?.capabilityId !== capabilityId) return;
    session.pendingNotification.value.fill(0);
    session.pendingNotification = null;
    if (session.notificationTimer) {
      this.clearTimer(session.notificationTimer);
      session.notificationTimer = null;
    }
  }

  private stopCapabilityMonitor(capability: CapabilityGrant): void {
    safeCall(capability.stopMonitor);
    capability.stopMonitor = null;
    capability.streaming = false;
  }

  private requireForeground(): void {
    if (!this.foreground) throw new Error("nearby_hardware_not_foreground");
  }

  private mintUniqueId(prefix: "ble-cap" | "ble-session", issuedIds: ReadonlySet<string>): string {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      let bytes: Uint8Array;
      try {
        bytes = this.secureRandomBytes(16);
      } catch {
        throw new Error("nearby_hardware_secure_random_unavailable");
      }
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 16) {
        throw new Error("nearby_hardware_secure_random_unavailable");
      }
      const id = `${prefix}-${[...bytes.slice(0, 16)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("")}`;
      if (!issuedIds.has(id)) return id;
    }
    throw new Error("nearby_hardware_secure_random_unavailable");
  }
}

/** Remotely callable, redacted provider surface. */
export class MobileNearbyHardwareShim implements EdgeIntegrationProvider {
  readonly id = "nearby-hardware";
  readonly shim = "hardware/mobile-ble-read-session";
  readonly events = ["embodiment-data"] as const;

  constructor(readonly controller: NearbyHardwareController) {}

  available(): Promise<boolean> {
    return this.controller.available();
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectArguments(args, []);
        return this.controller.status();
      case "pair":
        throw new Error("user_initiated_operation_required");
      case "read":
        rejectArguments(args, ["capabilityId"]);
        return this.controller.read(opaqueIdentifier(args.capabilityId));
      case "stream":
        rejectArguments(args, ["capabilityId", "enabled"]);
        if (typeof args.enabled !== "boolean") {
          throw new Error("nearby_hardware_stream_enabled_invalid");
        }
        return this.controller.setStreaming(opaqueIdentifier(args.capabilityId), args.enabled);
      case "disconnect":
        rejectArguments(args, []);
        return this.controller.disconnect();
      default:
        throw new Error("unsupported_nearby_hardware_operation");
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    return this.controller.subscribe(emit);
  }
}

let configuredController: NearbyHardwareController | null = null;

/** Installs the process-wide native adapter shared by Settings and the Robot Host provider factory. */
export function configureNearbyHardware(
  adapter: NearbyHardwareAdapter | null,
  options?: NearbyHardwareControllerOptions,
): NearbyHardwareController | null {
  if (configuredController) void configuredController.disconnect();
  configuredController = adapter ? new NearbyHardwareController(adapter, options) : null;
  return configuredController;
}

export function getNearbyHardwareController(): NearbyHardwareController | null {
  return configuredController;
}

export function setNearbyHardwareControllerForTests(
  controller: NearbyHardwareController | null,
): void {
  if (configuredController) void configuredController.disconnect();
  configuredController = controller;
}

export function makeNearbyHardwareEdgeIntegrations(
  controller: NearbyHardwareController | null = configuredController,
): EdgeIntegrationProvider[] {
  return controller ? [new MobileNearbyHardwareShim(controller)] : [];
}

export async function nearbyHardwareStatus(
  controller: NearbyHardwareController = requireConfiguredController(),
): Promise<NearbyHardwareStatus> {
  return controller.status();
}

export async function scanNearbyHardwareFromForeground(
  controller: NearbyHardwareController = requireConfiguredController(),
): Promise<NearbyHardwareLocalCandidate[]> {
  return controller.scanFromForeground();
}

export async function inspectNearbyHardwareFromForeground(
  embodimentId: string,
  controller: NearbyHardwareController = requireConfiguredController(),
): Promise<NearbyHardwareLocalInspection> {
  return controller.inspectFromForeground(embodimentId);
}

export async function connectNearbyHardwareFromForeground(
  embodimentId: string,
  capabilitySelectionIds: readonly string[],
  controller: NearbyHardwareController = requireConfiguredController(),
): Promise<NearbyHardwareStatus> {
  return controller.connectFromForeground(embodimentId, capabilitySelectionIds);
}

export async function disconnectNearbyHardware(
  controller: NearbyHardwareController = requireConfiguredController(),
): Promise<NearbyHardwareStatus> {
  return controller.disconnect();
}

function requireConfiguredController(): NearbyHardwareController {
  if (!configuredController) throw new Error("nearby_hardware_unavailable");
  return configuredController;
}

function normalizeCandidates(
  candidates: readonly NearbyHardwareLocalCandidate[],
): NearbyHardwareLocalCandidate[] {
  if (!Array.isArray(candidates)) throw new Error("nearby_hardware_scan_invalid");
  const seen = new Set<string>();
  const result: NearbyHardwareLocalCandidate[] = [];
  for (const candidate of candidates.slice(0, 100)) {
    const embodimentId = localIdentifier(candidate.embodimentId, "nearby_hardware_scan_invalid");
    if (seen.has(embodimentId)) continue;
    seen.add(embodimentId);
    result.push({
      embodimentId,
      name:
        typeof candidate.name === "string" && candidate.name.trim()
          ? candidate.name.trim().slice(0, 256)
          : null,
      rssi:
        typeof candidate.rssi === "number" && Number.isFinite(candidate.rssi)
          ? Math.max(-127, Math.min(20, Math.trunc(candidate.rssi)))
          : null,
    });
  }
  return result;
}

function normalizeInspection(
  inspection: NearbyHardwareLocalInspection,
): NearbyHardwareLocalInspection {
  const embodimentId = localIdentifier(
    inspection.embodimentId,
    "nearby_hardware_inspection_invalid",
  );
  if (!Array.isArray(inspection.characteristics)) {
    throw new Error("nearby_hardware_inspection_invalid");
  }
  const seen = new Set<string>();
  const characteristics = inspection.characteristics.slice(0, 512).map((characteristic) => {
    const selectionId = localIdentifier(
      characteristic.selectionId,
      "nearby_hardware_inspection_invalid",
    );
    if (seen.has(selectionId)) throw new Error("nearby_hardware_inspection_invalid");
    seen.add(selectionId);
    return {
      selectionId,
      serviceUuid: localIdentifier(
        characteristic.serviceUuid,
        "nearby_hardware_inspection_invalid",
      ),
      characteristicUuid: localIdentifier(
        characteristic.characteristicUuid,
        "nearby_hardware_inspection_invalid",
      ),
      readable: characteristic.readable === true,
      notifiable: characteristic.notifiable === true,
    };
  });
  return { embodimentId, characteristics };
}

function normalizeSelectionIds(selectionIds: readonly string[]): string[] {
  if (
    !Array.isArray(selectionIds) ||
    selectionIds.length < 1 ||
    selectionIds.length > MAX_NEARBY_HARDWARE_CAPABILITIES
  ) {
    throw new Error("nearby_hardware_selection_invalid");
  }
  const result = selectionIds.map((id) => localIdentifier(id, "nearby_hardware_selection_invalid"));
  if (new Set(result).size !== result.length) {
    throw new Error("nearby_hardware_selection_invalid");
  }
  return result;
}

function validateLocalConnection(selected: NearbyHardwareLocalConnection): void {
  if (
    !selected ||
    !isObjectHandle(selected.embodiment) ||
    !Array.isArray(selected.characteristics) ||
    selected.characteristics.length < 1 ||
    selected.characteristics.length > MAX_NEARBY_HARDWARE_CAPABILITIES
  ) {
    throw new Error("nearby_hardware_selection_invalid");
  }
  const handles = new Set<object>();
  for (const characteristic of selected.characteristics) {
    if (
      !characteristic ||
      !isObjectHandle(characteristic.handle) ||
      (characteristic.readable !== true && characteristic.notifiable !== true) ||
      handles.has(characteristic.handle)
    ) {
      throw new Error("nearby_hardware_selection_invalid");
    }
    handles.add(characteristic.handle);
  }
}

function isObjectHandle(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

function capabilityMetadata(capability: CapabilityGrant): NearbyHardwareCapabilityStatus {
  return {
    capabilityId: capability.capabilityId,
    readable: capability.readable,
    notifiable: capability.notifiable,
    streaming: capability.streaming,
  };
}

function rejectArguments(args: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  if (Object.keys(args).some((key) => !allowedSet.has(key))) {
    throw new Error("nearby_hardware_arguments_invalid");
  }
  if (Object.keys(args).length !== allowed.length) {
    throw new Error("nearby_hardware_arguments_invalid");
  }
}

function opaqueIdentifier(value: unknown): string {
  if (typeof value !== "string" || !/^ble-cap-[a-f0-9]{32}$/u.test(value)) {
    throw new Error("nearby_hardware_capability_id_invalid");
  }
  return value;
}

function localIdentifier(value: unknown, error: string): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > MAX_LOCAL_IDENTIFIER_LENGTH ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new Error(error);
  }
  return value;
}

function boundedBytes(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array) || value.byteLength > MAX_NEARBY_HARDWARE_VALUE_BYTES) {
    throw new Error("nearby_hardware_value_too_large");
  }
  return value;
}

function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = bytes[index + 1] ?? 0;
    const c = bytes[index + 2] ?? 0;
    const value = (a << 16) | (b << 8) | c;
    output += alphabet[(value >>> 18) & 63];
    output += alphabet[(value >>> 12) & 63];
    output += index + 1 < bytes.length ? alphabet[(value >>> 6) & 63] : "=";
    output += index + 2 < bytes.length ? alphabet[value & 63] : "=";
  }
  return output;
}

function defaultSecureRandomBytes(length: number): Uint8Array {
  const crypto = globalThis.crypto;
  if (!crypto?.getRandomValues) throw new Error("secure_random_unavailable");
  return crypto.getRandomValues(new Uint8Array(length));
}

function safeCall(callback: (() => void) | null | undefined): void {
  try {
    callback?.();
  } catch {
    // Revocation remains successful if a native cleanup callback fails.
  }
}

function fixedError(error: unknown, message: string): error is Error {
  return error instanceof Error && error.message === message;
}
