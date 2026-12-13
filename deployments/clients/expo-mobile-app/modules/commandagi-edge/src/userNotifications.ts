import type { EdgeIntegrationEvent, EdgeIntegrationProvider } from "@commandagi/host-core";
import * as Crypto from "expo-crypto";
import * as FileSystem from "expo-file-system";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";

export const MAX_MOBILE_USER_NOTIFICATION_TITLE_CODE_POINTS = 64;
export const MAX_MOBILE_USER_NOTIFICATION_TITLE_UTF8_BYTES = 128;
export const MAX_MOBILE_USER_NOTIFICATION_BODY_CODE_POINTS = 160;
export const MAX_MOBILE_USER_NOTIFICATION_UTF8_BYTES = 240;
export const MAX_ACTIVE_MOBILE_USER_NOTIFICATIONS = 16;
export const MOBILE_USER_NOTIFICATION_MINUTE_LIMIT = 3;
export const MOBILE_USER_NOTIFICATION_HOUR_LIMIT = 20;
export const MOBILE_USER_NOTIFICATION_CHANNEL_ID = "commandagi-attention-v1";

const STORE_VERSION = 1;
const STORE_FILENAME = "commandagi-owned-user-notifications-v1.json";
const MAX_STORE_BYTES = 64 * 1024;
const MAX_PENDING_ACTIVATIONS = 16;
const MAX_ACTIVATION_DEDUPE = 64;
const PRESENTATION_RECONCILE_GRACE_MS = 5_000;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const NOTIFICATION_ID = /^user-notification-[a-f0-9]{32}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const SALT = /^[a-f0-9]{32}$/u;
const DANGEROUS_CONTROLS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
const OWNED_MARKER_KEY = "commandagiOwnedUserNotification";
const OWNED_ID_KEY = "commandagiUserNotificationId";
const OWNED_SILENT_KEY = "commandagiUserNotificationSilent";

export type MobileUserNotificationPreviewMode = "generic" | "title-only" | "full";
export type MobileUserNotificationPermissionStatus =
  | "not-determined"
  | "denied"
  | "authorized"
  | "provisional"
  | "ephemeral";

export interface MobileUserNotificationConfiguration {
  enabled: boolean;
  previewMode: MobileUserNotificationPreviewMode;
  soundEnabled: boolean;
}

export interface MobileUserNotificationMetadata {
  notificationId: string;
  createdAt: number;
  submitted: true;
  mediaType: "text/plain";
  titleCodePoints: number;
  bodyCodePoints: number;
  utf8Bytes: number;
  silent: boolean;
}

export interface MobileUserNotificationsStatus {
  provider: "expo-local-notification";
  platformSupported: boolean;
  available: boolean;
  permissionGranted: boolean;
  permissionStatus: MobileUserNotificationPermissionStatus;
  canAskAgain: boolean;
  enabled: boolean;
  soundEnabled: boolean;
  previewMode: MobileUserNotificationPreviewMode;
  foreground: boolean;
  activeCount: number;
  maxActive: number;
  minuteLimit: number;
  hourLimit: number;
  delivery: "best-effort-submission";
  persistence: "bounded-metadata-file";
  channelId: typeof MOBILE_USER_NOTIFICATION_CHANNEL_ID;
}

interface PermissionSnapshot {
  granted: boolean;
  status: MobileUserNotificationPermissionStatus;
  canAskAgain: boolean;
  soundAllowed: boolean;
}

interface PersistedPolicy {
  enabled: boolean;
  previewMode: MobileUserNotificationPreviewMode;
  soundEnabled: boolean;
}

interface PersistedRecord {
  notificationId: string;
  requestDigest: string;
  contentDigest: string;
  metadata: MobileUserNotificationMetadata;
}

interface PersistedStore {
  version: typeof STORE_VERSION;
  salt: string;
  policy: PersistedPolicy;
  records: PersistedRecord[];
  submissionTimes: number[];
  pendingActivations: Array<{
    notificationId: string;
    createdAt: number;
    observedAt: number;
  }>;
  activatedIds: string[];
}

interface NormalizedText {
  title: string;
  body?: string;
  titleCodePoints: number;
  bodyCodePoints: number;
  utf8Bytes: number;
}

interface NotificationRuntime {
  DEFAULT_ACTION_IDENTIFIER: string;
  AndroidImportance: { DEFAULT: number };
  AndroidNotificationVisibility: { PRIVATE: number };
  AndroidNotificationPriority: { DEFAULT: string };
  IosAuthorizationStatus: {
    NOT_DETERMINED: number;
    DENIED: number;
    AUTHORIZED: number;
    PROVISIONAL: number;
    EPHEMERAL: number;
  };
  getPermissionsAsync(): Promise<Notifications.NotificationPermissionsStatus>;
  requestPermissionsAsync(
    request?: Notifications.NotificationPermissionsRequest,
  ): Promise<Notifications.NotificationPermissionsStatus>;
  getPresentedNotificationsAsync(): Promise<Notifications.Notification[]>;
  scheduleNotificationAsync(request: Notifications.NotificationRequestInput): Promise<string>;
  dismissNotificationAsync(identifier: string): Promise<void>;
  getNotificationChannelAsync(channelId: string): Promise<Notifications.NotificationChannel | null>;
  setNotificationChannelAsync(
    channelId: string,
    channel: Notifications.NotificationChannelInput,
  ): Promise<Notifications.NotificationChannel | null>;
  setNotificationHandler(handler: Notifications.NotificationHandler | null): void;
}

interface FileRuntime {
  documentDirectory: string | null;
  readAsStringAsync(path: string): Promise<string>;
  writeAsStringAsync(path: string, value: string): Promise<void>;
  deleteAsync(path: string, options?: { idempotent?: boolean }): Promise<void>;
}

export interface MobileUserNotificationsControllerOptions {
  notifications?: NotificationRuntime;
  files?: FileRuntime;
  platform?: "android" | "ios" | "other";
  foreground?: () => boolean;
  now?: () => number;
  randomBytes?: (length: number) => Uint8Array;
  digest?: (value: string) => Promise<string>;
}

/**
 * Policy-bearing, metadata-only controller for local notifications owned by CommandAGI.
 *
 * Proposed and rendered text exists only on the stack long enough to submit it to the OS. The
 * bounded file contains owner policy, opaque salted digests, lifecycle metadata, and rate windows.
 */
export class MobileUserNotificationsController {
  private readonly notifications: NotificationRuntime;
  private readonly files: FileRuntime;
  private readonly platform: "android" | "ios" | "other";
  private readonly foreground: () => boolean;
  private readonly now: () => number;
  private readonly randomBytes: (length: number) => Uint8Array;
  private readonly digest: (value: string) => Promise<string>;
  private readonly listeners = new Set<(event: EdgeIntegrationEvent) => void>();
  private store: PersistedStore | null = null;
  private initialization: Promise<void> | null = null;
  private serialized: Promise<void> = Promise.resolve();

  constructor(options: MobileUserNotificationsControllerOptions = {}) {
    this.notifications = options.notifications ?? (Notifications as NotificationRuntime);
    this.files = options.files ?? (FileSystem as FileRuntime);
    this.platform =
      options.platform ??
      (Platform.OS === "android" || Platform.OS === "ios" ? Platform.OS : "other");
    this.foreground = options.foreground ?? (() => AppState.currentState === "active");
    const clock = options.now ?? Date.now;
    this.now = () => {
      const value = clock();
      return Number.isSafeInteger(value) && value >= 0 ? value : 0;
    };
    this.randomBytes = options.randomBytes ?? ((length) => Crypto.getRandomBytes(length));
    this.digest =
      options.digest ??
      ((value) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value));
  }

  async available(): Promise<boolean> {
    return this.platformSupported() && this.storePath() !== null;
  }

  async status(): Promise<MobileUserNotificationsStatus> {
    return this.run(async () => {
      await this.initialize();
      return this.statusUnsafe(true);
    });
  }

  async configureFromForeground(
    configuration: MobileUserNotificationConfiguration,
  ): Promise<MobileUserNotificationsStatus> {
    return this.run(async () => {
      await this.initialize();
      if (!this.foreground()) throw new Error("mobile_user_notifications_not_foreground");
      validateConfiguration(configuration);
      if (!this.platformSupported() || !this.storePath()) {
        throw new Error("mobile_user_notifications_unavailable");
      }

      const current = this.requireStore();
      if (!configuration.enabled) {
        await this.dismissAllUnsafe();
        current.policy = {
          enabled: false,
          previewMode: configuration.previewMode,
          soundEnabled: false,
        };
        current.submissionTimes = [];
        await this.persist();
        return this.statusUnsafe(false);
      }

      await this.ensureAndroidChannel();
      let permission: Notifications.NotificationPermissionsStatus;
      try {
        permission = await this.notifications.requestPermissionsAsync({
          ios: {
            allowAlert: true,
            allowBadge: false,
            allowSound: configuration.soundEnabled,
            allowCriticalAlerts: false,
            allowDisplayInCarPlay: false,
            allowProvisional: false,
          },
          android: {},
        });
      } catch {
        throw new Error("mobile_user_notifications_permission_failed");
      }
      const snapshot = await this.permissionSnapshot(permission);
      if (!snapshot.granted) {
        await this.dismissAllUnsafe();
      } else if (current.policy.previewMode !== configuration.previewMode) {
        // A narrower preview policy must take effect immediately, including already-visible text.
        await this.dismissAllUnsafe();
      }
      current.policy = {
        enabled: snapshot.granted,
        previewMode: configuration.previewMode,
        soundEnabled: snapshot.granted && configuration.soundEnabled,
      };
      await this.persist();
      return this.statusUnsafe(false, snapshot);
    });
  }

  async call(operation: string, args: Record<string, unknown> = {}): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectExactArguments(args, [], []);
        return this.status();
      case "authorize":
      case "disconnect":
        throw new Error("user_initiated_operation_required");
      case "show":
        rejectExactArguments(args, ["requestId", "title"], ["body", "silent"]);
        return this.run(async () => {
          await this.initialize();
          return this.showUnsafe(args);
        });
      case "active":
        rejectExactArguments(args, [], []);
        return this.run(async () => {
          await this.initialize();
          await this.assertOperational();
          await this.reconcilePresented();
          const notifications = this.requireStore()
            .records.map((record) => ({ ...record.metadata }))
            .sort((a, b) => a.createdAt - b.createdAt);
          return { notifications, activeCount: notifications.length };
        });
      case "close":
        rejectExactArguments(args, ["notificationId"], []);
        return this.run(async () => {
          await this.initialize();
          await this.assertOperational();
          return this.closeUnsafe(parseNotificationId(args.notificationId));
        });
      default:
        throw new Error("unsupported_mobile_user_notifications_operation");
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    this.listeners.add(emit);
    void this.run(async () => {
      await this.initialize();
      if (!this.listeners.has(emit)) return;
      const store = this.requireStore();
      const pending = [...store.pendingActivations];
      for (const activation of pending) {
        this.safeEmit(emit, {
          event: "activated",
          payload: {
            notificationId: activation.notificationId,
            createdAt: activation.createdAt,
          },
          observedAt: activation.observedAt,
          id: `activated:${activation.notificationId}`,
        });
      }
      const drainedIds = new Set(pending.map(({ notificationId }) => notificationId));
      store.pendingActivations = store.pendingActivations.filter(
        ({ notificationId }) => !drainedIds.has(notificationId),
      );
      await this.persist();
    }).catch(() => {});
    return () => this.listeners.delete(emit);
  }

  async handleResponse(response: unknown): Promise<boolean> {
    const parsed = parseOwnedResponse(response, this.notifications.DEFAULT_ACTION_IDENTIFIER);
    if (!parsed) return false;
    return this.run(async () => {
      await this.initialize();
      const store = this.requireStore();
      if (store.activatedIds.includes(parsed.notificationId)) return true;
      const record = store.records.find(
        (candidate) => candidate.notificationId === parsed.notificationId,
      );
      if (!record || record.metadata.silent !== parsed.silent) return false;
      store.activatedIds.push(parsed.notificationId);
      if (store.activatedIds.length > MAX_ACTIVATION_DEDUPE) store.activatedIds.shift();

      store.records = store.records.filter(
        (candidate) => candidate.notificationId !== parsed.notificationId,
      );
      const event = this.metadataEvent("activated", record.metadata);
      if (this.listeners.size === 0) {
        store.pendingActivations.push({
          notificationId: record.metadata.notificationId,
          createdAt: record.metadata.createdAt,
          observedAt: event.observedAt ?? this.now(),
        });
        if (store.pendingActivations.length > MAX_PENDING_ACTIVATIONS) {
          store.pendingActivations.shift();
        }
      } else {
        for (const listener of this.listeners) this.safeEmit(listener, event);
      }
      await this.persist();
      return true;
    });
  }

  async nativeDeliveryFailed(identifier: unknown): Promise<void> {
    if (typeof identifier !== "string" || !NOTIFICATION_ID.test(identifier)) return;
    await this.run(async () => {
      await this.initialize();
      const store = this.requireStore();
      const record = store.records.find((candidate) => candidate.notificationId === identifier);
      if (!record) return;
      store.records = store.records.filter((candidate) => candidate.notificationId !== identifier);
      await this.persist();
      this.emit("delivery-failed", record.metadata);
    });
  }

  /** Terminal Host teardown: fail closed without mutating the broader OS permission. */
  async dispose(): Promise<void> {
    await this.run(async () => {
      await this.initialize();
      await this.dismissAllUnsafe();
      this.store = await this.defaultStore();
      this.listeners.clear();
      await this.persist();
    });
  }

  /** Sign-out boundary: dismiss only owned notifications and forget all owner-scoped metadata. */
  async reset(): Promise<void> {
    await this.run(async () => {
      await this.initialize();
      await this.dismissAllUnsafe();
      this.listeners.clear();
      this.store = await this.defaultStore();
      const path = this.storePath();
      if (path) {
        try {
          await this.files.deleteAsync(path, { idempotent: true });
        } catch {
          // In-memory policy still fails closed even when best-effort file removal fails.
        }
      }
    });
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.serialized.then(operation, operation);
    this.serialized = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async initialize(): Promise<void> {
    if (this.store) return;
    if (this.initialization) return this.initialization;
    this.initialization = (async () => {
      this.store = await this.loadStore();
      await this.reconcilePresented();
    })();
    try {
      await this.initialization;
    } finally {
      this.initialization = null;
    }
  }

  private async showUnsafe(args: Record<string, unknown>): Promise<MobileUserNotificationMetadata> {
    if (!this.platformSupported() || !this.storePath()) {
      throw new Error("mobile_user_notifications_unavailable");
    }
    const store = this.requireStore();
    const permission = await this.assertOperational();
    if (args.silent !== undefined && typeof args.silent !== "boolean") {
      throw new Error("user_notification_payload_invalid");
    }
    const silent = args.silent === undefined ? true : args.silent;
    if (!silent && (!store.policy.soundEnabled || !permission.soundAllowed)) {
      throw new Error("mobile_user_notifications_sound_disabled");
    }
    const requestId = parseRequestId(args.requestId);
    const text = normalizeMobileUserNotificationText(args.title, args.body);
    const requestDigest = await this.saltedDigest(`request\u0000${requestId}`);
    const contentDigest = await this.saltedDigest(
      `content\u0000${JSON.stringify([text.title, text.body ?? null, silent])}`,
    );
    const existing = store.records.find((record) => record.requestDigest === requestDigest);
    if (existing) {
      if (existing.contentDigest !== contentDigest) {
        throw new Error("user_notification_request_conflict");
      }
      return { ...existing.metadata };
    }

    this.pruneRates();
    const now = this.now();
    const minuteCount = store.submissionTimes.filter((time) => now - time < 60_000).length;
    if (
      minuteCount >= MOBILE_USER_NOTIFICATION_MINUTE_LIMIT ||
      store.submissionTimes.length >= MOBILE_USER_NOTIFICATION_HOUR_LIMIT
    ) {
      throw new Error("mobile_user_notifications_rate_limited");
    }
    if (store.records.length >= MAX_ACTIVE_MOBILE_USER_NOTIFICATIONS) {
      throw new Error("mobile_user_notifications_active_limit");
    }

    await this.ensureAndroidChannel();
    const metadata: MobileUserNotificationMetadata = {
      notificationId: this.mintNotificationId(),
      createdAt: now,
      submitted: true,
      mediaType: "text/plain",
      titleCodePoints: text.titleCodePoints,
      bodyCodePoints: text.bodyCodePoints,
      utf8Bytes: text.utf8Bytes,
      silent,
    };
    const record: PersistedRecord = {
      notificationId: metadata.notificationId,
      requestDigest,
      contentDigest,
      metadata,
    };
    store.records.push(record);
    store.submissionTimes.push(now);
    await this.persist();

    const rendered = render(text, store.policy.previewMode);
    try {
      const identifier = await this.notifications.scheduleNotificationAsync({
        identifier: metadata.notificationId,
        content: {
          ...rendered,
          data: {
            [OWNED_MARKER_KEY]: STORE_VERSION,
            [OWNED_ID_KEY]: metadata.notificationId,
            [OWNED_SILENT_KEY]: silent,
          },
          sound: silent ? false : "default",
          autoDismiss: true,
          priority: this.notifications.AndroidNotificationPriority
            .DEFAULT as Notifications.AndroidNotificationPriority,
          interruptionLevel: "active",
        },
        trigger:
          this.platform === "android" ? { channelId: MOBILE_USER_NOTIFICATION_CHANNEL_ID } : null,
      });
      if (identifier !== metadata.notificationId) {
        throw new Error("identifier_mismatch");
      }
    } catch {
      store.records = store.records.filter((candidate) => candidate !== record);
      store.submissionTimes.pop();
      await this.persist();
      this.emit("delivery-failed", metadata);
      throw new Error("mobile_user_notification_show_failed");
    }
    return { ...metadata };
  }

  private async closeUnsafe(
    notificationId: string,
  ): Promise<{ notificationId: string; closeRequested: true }> {
    const store = this.requireStore();
    const record = store.records.find((candidate) => candidate.notificationId === notificationId);
    if (!record) throw new Error("mobile_user_notification_not_active");
    store.records = store.records.filter((candidate) => candidate !== record);
    await this.persist();
    try {
      await this.notifications.dismissNotificationAsync(notificationId);
    } catch {
      // Native removal is explicitly best effort.
    }
    this.emit("closed", record.metadata);
    return { notificationId, closeRequested: true };
  }

  private async statusUnsafe(
    reconcile: boolean,
    knownPermission?: PermissionSnapshot,
  ): Promise<MobileUserNotificationsStatus> {
    if (reconcile) await this.reconcilePresented();
    const platformSupported = this.platformSupported();
    const available = platformSupported && this.storePath() !== null;
    const permission = knownPermission ?? (await this.permissionSnapshot());
    const policy = this.requireStore().policy;
    const enabled = available && policy.enabled && permission.granted;
    return {
      provider: "expo-local-notification",
      platformSupported,
      available,
      permissionGranted: permission.granted,
      permissionStatus: permission.status,
      canAskAgain: permission.canAskAgain,
      enabled,
      soundEnabled: enabled && policy.soundEnabled && permission.soundAllowed,
      previewMode: policy.previewMode,
      foreground: this.foreground(),
      activeCount: this.requireStore().records.length,
      maxActive: MAX_ACTIVE_MOBILE_USER_NOTIFICATIONS,
      minuteLimit: MOBILE_USER_NOTIFICATION_MINUTE_LIMIT,
      hourLimit: MOBILE_USER_NOTIFICATION_HOUR_LIMIT,
      delivery: "best-effort-submission",
      persistence: "bounded-metadata-file",
      channelId: MOBILE_USER_NOTIFICATION_CHANNEL_ID,
    };
  }

  private async permissionSnapshot(
    known?: Notifications.NotificationPermissionsStatus,
  ): Promise<PermissionSnapshot> {
    if (!this.platformSupported()) {
      return {
        granted: false,
        status: "denied",
        canAskAgain: false,
        soundAllowed: false,
      };
    }
    let permission = known;
    if (!permission) {
      try {
        permission = await this.notifications.getPermissionsAsync();
      } catch {
        return {
          granted: false,
          status: "denied",
          canAskAgain: false,
          soundAllowed: false,
        };
      }
    }
    if (this.platform === "ios") {
      const authorization = permission.ios?.status;
      const statuses = this.notifications.IosAuthorizationStatus;
      const status: MobileUserNotificationPermissionStatus =
        authorization === statuses.AUTHORIZED
          ? "authorized"
          : authorization === statuses.PROVISIONAL
            ? "provisional"
            : authorization === statuses.EPHEMERAL
              ? "ephemeral"
              : authorization === statuses.NOT_DETERMINED
                ? "not-determined"
                : "denied";
      const granted = status === "authorized" || status === "provisional" || status === "ephemeral";
      return {
        granted,
        status,
        canAskAgain: permission.canAskAgain === true,
        soundAllowed: granted && permission.ios?.allowsSound === true,
      };
    }

    const granted = permission.granted === true || permission.status === "granted";
    let soundAllowed = granted;
    try {
      const channel = await this.notifications.getNotificationChannelAsync(
        MOBILE_USER_NOTIFICATION_CHANNEL_ID,
      );
      if (channel) {
        soundAllowed = channel.importance > 2 && channel.sound !== null;
      }
    } catch {
      soundAllowed = false;
    }
    const status: MobileUserNotificationPermissionStatus = granted
      ? "authorized"
      : permission.status === "undetermined"
        ? "not-determined"
        : "denied";
    return {
      granted,
      status,
      canAskAgain: permission.canAskAgain === true,
      soundAllowed,
    };
  }

  private async ensureAndroidChannel(): Promise<void> {
    if (this.platform !== "android") return;
    let existing: Notifications.NotificationChannel | null;
    try {
      existing = await this.notifications.getNotificationChannelAsync(
        MOBILE_USER_NOTIFICATION_CHANNEL_ID,
      );
    } catch {
      throw new Error("mobile_user_notifications_channel_unavailable");
    }
    if (existing) return;
    try {
      const created = await this.notifications.setNotificationChannelAsync(
        MOBILE_USER_NOTIFICATION_CHANNEL_ID,
        {
          name: "CommandAGI attention",
          description: "Owner-enabled notifications from CommandAGI agents",
          importance: this.notifications.AndroidImportance
            .DEFAULT as Notifications.AndroidImportance,
          sound: "default",
          enableVibrate: false,
          showBadge: false,
          lockscreenVisibility: this.notifications.AndroidNotificationVisibility
            .PRIVATE as Notifications.AndroidNotificationVisibility,
        },
      );
      if (!created) throw new Error("channel_not_created");
    } catch {
      throw new Error("mobile_user_notifications_channel_unavailable");
    }
  }

  private async reconcilePresented(): Promise<void> {
    if (!this.store || !this.platformSupported()) return;
    let presented: Notifications.Notification[];
    try {
      presented = await this.notifications.getPresentedNotificationsAsync();
    } catch {
      return;
    }
    const ownedPresented = new Set<string>();
    const orphanIds: string[] = [];
    for (const notification of presented.slice(0, 256)) {
      const owned = parseOwnedNotification(notification);
      if (!owned) continue;
      const id = owned.notificationId;
      if (this.store.records.some((record) => record.notificationId === id)) {
        ownedPresented.add(id);
      } else {
        orphanIds.push(id);
      }
    }
    const previous = this.store.records;
    this.store.records = previous.filter(
      (record) =>
        ownedPresented.has(record.notificationId) ||
        this.now() - record.metadata.createdAt < PRESENTATION_RECONCILE_GRACE_MS,
    );
    const disappeared = previous.filter(
      (record) =>
        !ownedPresented.has(record.notificationId) &&
        this.now() - record.metadata.createdAt >= PRESENTATION_RECONCILE_GRACE_MS,
    );
    for (const id of orphanIds.slice(0, MAX_ACTIVE_MOBILE_USER_NOTIFICATIONS)) {
      try {
        await this.notifications.dismissNotificationAsync(id);
      } catch {
        // Reconciliation never touches foreign notifications and owned removal is best effort.
      }
    }
    if (this.store.records.length !== previous.length || orphanIds.length > 0) {
      await this.persist();
    }
    for (const record of disappeared) this.emit("closed", record.metadata);
  }

  private async dismissAllUnsafe(): Promise<void> {
    const store = this.requireStore();
    const ids = store.records.map((record) => record.notificationId);
    store.records = [];
    await this.persist();
    for (const id of ids) {
      try {
        await this.notifications.dismissNotificationAsync(id);
      } catch {
        // Never call dismissAllNotificationsAsync: other app features own their notifications.
      }
    }
  }

  private async loadStore(): Promise<PersistedStore> {
    const fallback = await this.defaultStore();
    const path = this.storePath();
    if (!path) return fallback;
    try {
      const text = await this.files.readAsStringAsync(path);
      if (utf8Length(text) > MAX_STORE_BYTES) return fallback;
      return normalizeStore(JSON.parse(text), fallback.salt, this.now());
    } catch {
      return fallback;
    }
  }

  private async defaultStore(): Promise<PersistedStore> {
    return {
      version: STORE_VERSION,
      salt: randomHex(this.randomBytes, 16),
      policy: { enabled: false, previewMode: "generic", soundEnabled: false },
      records: [],
      submissionTimes: [],
      pendingActivations: [],
      activatedIds: [],
    };
  }

  private requireStore(): PersistedStore {
    if (!this.store) throw new Error("mobile_user_notifications_unavailable");
    return this.store;
  }

  private async persist(): Promise<void> {
    const path = this.storePath();
    if (!path) throw new Error("mobile_user_notifications_storage_unavailable");
    const value = JSON.stringify(this.requireStore());
    if (utf8Length(value) > MAX_STORE_BYTES) {
      throw new Error("mobile_user_notifications_storage_unavailable");
    }
    try {
      await this.files.writeAsStringAsync(path, value);
    } catch {
      throw new Error("mobile_user_notifications_storage_unavailable");
    }
  }

  private storePath(): string | null {
    return this.files.documentDirectory ? `${this.files.documentDirectory}${STORE_FILENAME}` : null;
  }

  private platformSupported(): boolean {
    return this.platform === "android" || this.platform === "ios";
  }

  private pruneRates(): void {
    const cutoff = this.now() - 60 * 60_000;
    const store = this.requireStore();
    store.submissionTimes = store.submissionTimes
      .filter((time) => Number.isSafeInteger(time) && time > cutoff && time <= this.now())
      .slice(-MOBILE_USER_NOTIFICATION_HOUR_LIMIT);
  }

  private async assertOperational(): Promise<PermissionSnapshot> {
    if (!this.foreground()) throw new Error("mobile_user_notifications_not_foreground");
    const permission = await this.permissionSnapshot();
    if (!this.requireStore().policy.enabled || !permission.granted) {
      throw new Error("mobile_user_notifications_disabled");
    }
    return permission;
  }

  private mintNotificationId(): string {
    const existing = new Set(this.requireStore().records.map((record) => record.notificationId));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const id = `user-notification-${randomHex(this.randomBytes, 16)}`;
      if (!existing.has(id)) return id;
    }
    throw new Error("mobile_user_notifications_secure_random_unavailable");
  }

  private async saltedDigest(value: string): Promise<string> {
    let digest: string;
    try {
      digest = await this.digest(`${this.requireStore().salt}\u0000${value}`);
    } catch {
      throw new Error("mobile_user_notifications_digest_unavailable");
    }
    if (!SHA256.test(digest)) throw new Error("mobile_user_notifications_digest_unavailable");
    return digest;
  }

  private metadataEvent(
    event: "activated" | "closed" | "delivery-failed",
    metadata: MobileUserNotificationMetadata,
  ): EdgeIntegrationEvent {
    return {
      event,
      payload: {
        notificationId: metadata.notificationId,
        createdAt: metadata.createdAt,
      },
      observedAt: this.now(),
      id: `${event}:${metadata.notificationId}`,
    };
  }

  private emit(
    event: "activated" | "closed" | "delivery-failed",
    metadata: MobileUserNotificationMetadata,
  ): void {
    const value = this.metadataEvent(event, metadata);
    for (const listener of this.listeners) this.safeEmit(listener, value);
  }

  private safeEmit(listener: (event: EdgeIntegrationEvent) => void, event: EdgeIntegrationEvent) {
    try {
      listener(event);
    } catch {
      // Observers cannot change local notification lifecycle.
    }
  }
}

export class MobileLocalUserNotificationsShim implements EdgeIntegrationProvider {
  readonly id = "user-notifications";
  readonly shim = "user-notifications/mobile-local";
  readonly events = ["activated", "closed", "delivery-failed"] as const;

  constructor(private readonly controller: MobileUserNotificationsController) {}

  available(): Promise<boolean> {
    return this.controller.available();
  }

  call(operation: string, args: Record<string, unknown> = {}): Promise<unknown> {
    return this.controller.call(operation, args);
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    return this.controller.subscribe(emit);
  }

  dispose(): Promise<void> {
    return this.controller.dispose();
  }
}

let controller: MobileUserNotificationsController | null = null;
let foregroundHandlerToken: symbol | null = null;

export function getMobileUserNotificationsController(): MobileUserNotificationsController {
  return (controller ??= new MobileUserNotificationsController());
}

export function setMobileUserNotificationsControllerForTests(
  value: MobileUserNotificationsController | null,
): void {
  controller = value;
}

export function makeMobileUserNotificationEdgeIntegrations(): EdgeIntegrationProvider[] {
  return Platform.OS === "android" || Platform.OS === "ios"
    ? [new MobileLocalUserNotificationsShim(getMobileUserNotificationsController())]
    : [];
}

export function mobileUserNotificationsStatus(): Promise<MobileUserNotificationsStatus> {
  return getMobileUserNotificationsController().status();
}

export function configureMobileUserNotificationsFromForeground(
  configuration: MobileUserNotificationConfiguration,
): Promise<MobileUserNotificationsStatus> {
  return getMobileUserNotificationsController().configureFromForeground(configuration);
}

export function handleOwnedUserNotificationResponse(response: unknown): Promise<boolean> {
  return getMobileUserNotificationsController().handleResponse(response);
}

/**
 * Install Expo's foreground decision hook. Foreign push/job notifications retain Expo's default
 * behavior (no foreground presentation); only strict CommandAGI-owned markers are presented.
 */
export interface AdditionalForegroundNotificationPresentation {
  show: boolean;
  playSound: boolean;
}

export function installMobileUserNotificationForegroundHandler(
  additionalPresentation?: (
    notification: Notifications.Notification,
  ) => AdditionalForegroundNotificationPresentation | null,
): () => void {
  const token = Symbol("mobile-user-notification-handler");
  foregroundHandlerToken = token;
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const owned = parseOwnedNotification(notification);
      const additional = owned ? null : (additionalPresentation?.(notification) ?? null);
      return {
        shouldShowAlert: owned !== null || additional?.show === true,
        shouldPlaySound: owned !== null ? owned.silent === false : additional?.playSound === true,
        shouldSetBadge: false,
        priority: Notifications.AndroidNotificationPriority.DEFAULT,
      };
    },
    handleError: (notificationId) => {
      void getMobileUserNotificationsController().nativeDeliveryFailed(notificationId);
    },
  });
  return () => {
    if (foregroundHandlerToken !== token) return;
    foregroundHandlerToken = null;
    Notifications.setNotificationHandler(null);
  };
}

export function disposeMobileUserNotifications(): Promise<void> {
  return getMobileUserNotificationsController().dispose();
}

export function resetMobileUserNotifications(): Promise<void> {
  return getMobileUserNotificationsController().reset();
}

export function normalizeMobileUserNotificationText(
  titleValue: unknown,
  bodyValue: unknown,
): NormalizedText {
  const title = normalizeField(titleValue, "title");
  const body = bodyValue === undefined ? undefined : normalizeField(bodyValue, "body");
  const titleCodePoints = Array.from(title).length;
  const bodyCodePoints = body === undefined ? 0 : Array.from(body).length;
  const titleBytes = utf8Length(title);
  const bodyBytes = body === undefined ? 0 : utf8Length(body);
  if (
    titleCodePoints > MAX_MOBILE_USER_NOTIFICATION_TITLE_CODE_POINTS ||
    titleBytes > MAX_MOBILE_USER_NOTIFICATION_TITLE_UTF8_BYTES ||
    bodyCodePoints > MAX_MOBILE_USER_NOTIFICATION_BODY_CODE_POINTS ||
    titleBytes + bodyBytes > MAX_MOBILE_USER_NOTIFICATION_UTF8_BYTES
  ) {
    throw new Error("user_notification_payload_invalid");
  }
  return {
    title,
    ...(body === undefined ? {} : { body }),
    titleCodePoints,
    bodyCodePoints,
    utf8Bytes: titleBytes + bodyBytes,
  };
}

function validateConfiguration(value: MobileUserNotificationConfiguration): void {
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).some((key) => !["enabled", "previewMode", "soundEnabled"].includes(key)) ||
    typeof value.enabled !== "boolean" ||
    typeof value.soundEnabled !== "boolean" ||
    !isPreviewMode(value.previewMode)
  ) {
    throw new Error("mobile_user_notifications_configuration_invalid");
  }
}

function isPreviewMode(value: unknown): value is MobileUserNotificationPreviewMode {
  return value === "generic" || value === "title-only" || value === "full";
}

function normalizeField(value: unknown, field: "title" | "body"): string {
  if (typeof value !== "string") throw new Error("user_notification_payload_invalid");
  const text = value.replace(/\r\n?/gu, "\n").normalize("NFC");
  if (
    !text.trim() ||
    DANGEROUS_CONTROLS.test(text) ||
    (field === "title" && text.includes("\n")) ||
    !Number.isFinite(utf8Length(text))
  ) {
    throw new Error("user_notification_payload_invalid");
  }
  return text;
}

function render(
  text: NormalizedText,
  previewMode: MobileUserNotificationPreviewMode,
): { title: string; body?: string } {
  if (previewMode === "generic") {
    return { title: "CommandAGI", body: "CommandAGI needs your attention" };
  }
  if (previewMode === "title-only") return { title: text.title };
  return {
    title: text.title,
    ...(text.body === undefined ? {} : { body: text.body }),
  };
}

function parseRequestId(value: unknown): string {
  if (typeof value !== "string" || !REQUEST_ID.test(value)) {
    throw new Error("user_notification_request_id_invalid");
  }
  return value;
}

function parseNotificationId(value: unknown): string {
  if (typeof value !== "string" || !NOTIFICATION_ID.test(value)) {
    throw new Error("user_notification_id_invalid");
  }
  return value;
}

function parseOwnedNotification(
  value: unknown,
): { notificationId: string; silent: boolean } | null {
  const notification = record(value);
  const request = record(notification.request);
  const content = record(request.content);
  const data = record(content.data);
  const identifier = request.identifier;
  const marker = data[OWNED_MARKER_KEY];
  const markedId = data[OWNED_ID_KEY];
  const silent = data[OWNED_SILENT_KEY];
  return marker === STORE_VERSION &&
    typeof identifier === "string" &&
    typeof markedId === "string" &&
    typeof silent === "boolean" &&
    identifier === markedId &&
    NOTIFICATION_ID.test(identifier)
    ? { notificationId: identifier, silent }
    : null;
}

function parseOwnedResponse(
  value: unknown,
  defaultActionIdentifier: string,
): { notificationId: string; silent: boolean } | null {
  const response = record(value);
  if (response.actionIdentifier !== defaultActionIdentifier) return null;
  const owned = parseOwnedNotification(response.notification);
  return owned ? { notificationId: owned.notificationId, silent: owned.silent } : null;
}

function normalizeStore(value: unknown, fallbackSalt: string, now: number): PersistedStore {
  const candidate = record(value);
  const raw = candidate.version === STORE_VERSION ? candidate : {};
  const rawPolicy = record(raw.policy);
  const policy: PersistedPolicy = {
    enabled: rawPolicy.enabled === true,
    previewMode: isPreviewMode(rawPolicy.previewMode) ? rawPolicy.previewMode : "generic",
    soundEnabled: rawPolicy.enabled === true && rawPolicy.soundEnabled === true,
  };
  const records: PersistedRecord[] = [];
  const seenIds = new Set<string>();
  const seenRequests = new Set<string>();
  if (Array.isArray(raw.records)) {
    for (const candidate of raw.records) {
      const parsed = normalizeRecord(candidate, now);
      if (!parsed || seenIds.has(parsed.notificationId) || seenRequests.has(parsed.requestDigest)) {
        continue;
      }
      records.push(parsed);
      seenIds.add(parsed.notificationId);
      seenRequests.add(parsed.requestDigest);
      if (records.length >= MAX_ACTIVE_MOBILE_USER_NOTIFICATIONS) break;
    }
  }
  const submissionTimes = Array.isArray(raw.submissionTimes)
    ? raw.submissionTimes
        .filter(
          (time): time is number =>
            Number.isSafeInteger(time) && time >= 0 && time <= now && now - time < 60 * 60_000,
        )
        .sort((a, b) => a - b)
        .slice(-MOBILE_USER_NOTIFICATION_HOUR_LIMIT)
    : [];
  const activatedIds = Array.isArray(raw.activatedIds)
    ? [...new Set(raw.activatedIds)]
        .filter((id): id is string => typeof id === "string" && NOTIFICATION_ID.test(id))
        .slice(-MAX_ACTIVATION_DEDUPE)
    : [];
  const pendingActivations: PersistedStore["pendingActivations"] = [];
  if (Array.isArray(raw.pendingActivations)) {
    const seen = new Set<string>();
    for (const candidate of raw.pendingActivations) {
      const activation = record(candidate);
      if (
        typeof activation.notificationId !== "string" ||
        !NOTIFICATION_ID.test(activation.notificationId) ||
        seen.has(activation.notificationId) ||
        !safeIntegerIn(activation.createdAt, 0, now) ||
        !safeIntegerIn(activation.observedAt, activation.createdAt, now)
      ) {
        continue;
      }
      seen.add(activation.notificationId);
      pendingActivations.push({
        notificationId: activation.notificationId,
        createdAt: activation.createdAt,
        observedAt: activation.observedAt,
      });
      if (pendingActivations.length >= MAX_PENDING_ACTIVATIONS) break;
    }
  }
  return {
    version: STORE_VERSION,
    salt: typeof raw.salt === "string" && SALT.test(raw.salt) ? raw.salt : fallbackSalt,
    policy,
    records,
    submissionTimes,
    pendingActivations,
    activatedIds,
  };
}

function normalizeRecord(value: unknown, now: number): PersistedRecord | null {
  const raw = record(value);
  const metadata = normalizeMetadata(raw.metadata, now);
  if (
    !metadata ||
    raw.notificationId !== metadata.notificationId ||
    typeof raw.requestDigest !== "string" ||
    !SHA256.test(raw.requestDigest) ||
    typeof raw.contentDigest !== "string" ||
    !SHA256.test(raw.contentDigest)
  ) {
    return null;
  }
  return {
    notificationId: metadata.notificationId,
    requestDigest: raw.requestDigest,
    contentDigest: raw.contentDigest,
    metadata,
  };
}

function normalizeMetadata(value: unknown, now: number): MobileUserNotificationMetadata | null {
  const raw = record(value);
  if (
    typeof raw.notificationId !== "string" ||
    !NOTIFICATION_ID.test(raw.notificationId) ||
    !safeIntegerIn(raw.createdAt, 0, now) ||
    raw.submitted !== true ||
    raw.mediaType !== "text/plain" ||
    !safeIntegerIn(raw.titleCodePoints, 1, MAX_MOBILE_USER_NOTIFICATION_TITLE_CODE_POINTS) ||
    !safeIntegerIn(raw.bodyCodePoints, 0, MAX_MOBILE_USER_NOTIFICATION_BODY_CODE_POINTS) ||
    !safeIntegerIn(
      raw.utf8Bytes,
      typeof raw.titleCodePoints === "number" && typeof raw.bodyCodePoints === "number"
        ? raw.titleCodePoints + raw.bodyCodePoints
        : 1,
      MAX_MOBILE_USER_NOTIFICATION_UTF8_BYTES,
    ) ||
    typeof raw.silent !== "boolean"
  ) {
    return null;
  }
  return {
    notificationId: raw.notificationId,
    createdAt: raw.createdAt,
    submitted: true,
    mediaType: "text/plain",
    titleCodePoints: raw.titleCodePoints,
    bodyCodePoints: raw.bodyCodePoints,
    utf8Bytes: raw.utf8Bytes,
    silent: raw.silent,
  };
}

function safeIntegerIn(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}

function rejectExactArguments(
  args: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): void {
  const keys = Object.keys(args);
  if (
    required.some((key) => !Object.prototype.hasOwnProperty.call(args, key)) ||
    keys.some((key) => !required.includes(key) && !optional.includes(key))
  ) {
    throw new Error("user_notification_payload_unsupported");
  }
}

function randomHex(randomBytes: (length: number) => Uint8Array, length: number): string {
  let bytes: Uint8Array;
  try {
    bytes = randomBytes(length);
  } catch {
    throw new Error("mobile_user_notifications_secure_random_unavailable");
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < length) {
    throw new Error("mobile_user_notifications_secure_random_unavailable");
  }
  return [...bytes.slice(0, length)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function utf8Length(value: string): number {
  let length = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      return Number.POSITIVE_INFINITY;
    }
    if (codePoint <= 0x7f) length += 1;
    else if (codePoint <= 0x7ff) length += 2;
    else if (codePoint <= 0xffff) length += 3;
    else length += 4;
  }
  return length;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
