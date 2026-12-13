import { randomBytes } from "node:crypto";

import type { EdgeIntegrationEvent, EdgeIntegrationProvider } from "@commandagi/host-core";

export const MAX_USER_NOTIFICATION_TITLE_CODE_POINTS = 64;
export const MAX_USER_NOTIFICATION_TITLE_UTF8_BYTES = 128;
export const MAX_USER_NOTIFICATION_BODY_CODE_POINTS = 160;
export const MAX_USER_NOTIFICATION_UTF8_BYTES = 240;
export const MAX_ACTIVE_USER_NOTIFICATIONS = 16;
export const USER_NOTIFICATION_MINUTE_LIMIT = 3;
export const USER_NOTIFICATION_HOUR_LIMIT = 20;

const USER_NOTIFICATION_ID = /^user-notification-[a-f0-9]{32}$/u;
const USER_NOTIFICATION_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const DANGEROUS_NOTIFICATION_CONTROLS =
  /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;

export type UserNotificationPreviewMode = "generic" | "title-only" | "full";

export interface UserNotificationBackendInput {
  title: string;
  body?: string;
  silent: boolean;
}

export interface UserNotificationBackendHandlers {
  onActivated(): void;
  onClosed(): void;
  onFailed(): void;
}

export interface UserNotificationHandle {
  close(): void;
}

/** Electron is one implementation; the provider itself deliberately has no Electron dependency. */
export interface UserNotificationBackend {
  isSupported(): boolean;
  show(
    notification: UserNotificationBackendInput,
    handlers: UserNotificationBackendHandlers,
  ): UserNotificationHandle;
}

export interface UserNotificationPolicy {
  enabled(): boolean;
  soundEnabled(): boolean;
  previewMode(): UserNotificationPreviewMode;
  unlocked(): boolean;
}

export interface UserNotificationMetadata {
  notificationId: string;
  createdAt: number;
  submitted: true;
  mediaType: "text/plain";
  titleCodePoints: number;
  bodyCodePoints: number;
  utf8Bytes: number;
  silent: boolean;
}

export interface UserNotificationsStatus {
  provider: "electron-main-notification";
  available: boolean;
  enabled: boolean;
  soundEnabled: boolean;
  previewMode: UserNotificationPreviewMode;
  unlocked: boolean;
  activeCount: number;
  maxActive: number;
  minuteLimit: number;
  hourLimit: number;
  delivery: "best-effort-submission";
  persistence: "process-memory-only";
}

export interface UserNotificationsProviderOptions {
  backend: UserNotificationBackend | null;
  policy: UserNotificationPolicy;
  now?: () => number;
  secureRandomBytes?: (length: number) => Uint8Array;
}

interface ActiveNotification {
  requestId: string;
  fingerprint: string;
  metadata: UserNotificationMetadata;
  handle: UserNotificationHandle | null;
}

interface NormalizedNotificationText {
  title: string;
  body?: string;
  titleCodePoints: number;
  bodyCodePoints: number;
  utf8Bytes: number;
}

/**
 * CommandAGI-owned outbound notifications.
 *
 * The cloud may request a bounded prompt only while the owner-controlled desktop toggle is on.
 * Content is passed directly to the injected OS backend and is never returned by status, results,
 * active listings, or events.
 */
export class UserNotificationsProvider implements EdgeIntegrationProvider {
  readonly id = "user-notifications";
  readonly shim = "notifications/electron-owned";
  readonly events = ["activated", "closed", "delivery-failed"] as const;

  private readonly backend: UserNotificationBackend | null;
  private readonly policy: UserNotificationPolicy;
  private readonly now: () => number;
  private readonly secureRandomBytes: (length: number) => Uint8Array;
  private readonly listeners = new Set<(event: EdgeIntegrationEvent) => void>();
  private readonly activeById = new Map<string, ActiveNotification>();
  private readonly activeByRequestId = new Map<string, ActiveNotification>();
  private submissionTimes: number[] = [];

  constructor(options: UserNotificationsProviderOptions) {
    this.backend = options.backend;
    this.policy = options.policy;
    const clock = options.now ?? Date.now;
    this.now = () => {
      const value = clock();
      return Number.isSafeInteger(value) && value >= 0 ? value : 0;
    };
    this.secureRandomBytes =
      options.secureRandomBytes ?? ((length) => new Uint8Array(randomBytes(length)));
  }

  async available(): Promise<boolean> {
    return this.backendSupported();
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectExactArguments(args, [], []);
        return this.status();
      case "show":
        rejectExactArguments(args, ["requestId", "title"], ["body", "silent"]);
        return this.show(args);
      case "active":
        rejectExactArguments(args, [], []);
        return this.active();
      case "close":
        rejectExactArguments(args, ["notificationId"], []);
        return this.close(notificationId(args.notificationId));
      case "disconnect":
        rejectExactArguments(args, [], []);
        this.closeAll();
        return this.status();
      default:
        throw new Error("unsupported_user_notifications_operation");
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    this.listeners.add(emit);
    return () => this.listeners.delete(emit);
  }

  status(): UserNotificationsStatus {
    const policy = this.policySnapshot();
    const available = this.backendSupported();
    if (!available || !policy.enabled || !policy.unlocked) this.closeAll();
    return {
      provider: "electron-main-notification",
      available,
      enabled: policy.enabled,
      soundEnabled: policy.enabled && policy.soundEnabled,
      previewMode: policy.previewMode,
      unlocked: policy.unlocked,
      activeCount: this.activeById.size,
      maxActive: MAX_ACTIVE_USER_NOTIFICATIONS,
      minuteLimit: USER_NOTIFICATION_MINUTE_LIMIT,
      hourLimit: USER_NOTIFICATION_HOUR_LIMIT,
      delivery: "best-effort-submission",
      persistence: "process-memory-only",
    };
  }

  /** Close every process-owned handle and erase all idempotency/content authority. */
  closeAll(): void {
    const records = [...this.activeById.values()];
    for (const record of records) {
      this.remove(record);
      this.safeClose(record);
    }
  }

  /** User-boundary teardown: revoke live handles and forget process-memory throttling metadata. */
  reset(): void {
    this.closeAll();
    this.submissionTimes = [];
  }

  private show(args: Record<string, unknown>): UserNotificationMetadata {
    const policy = this.policySnapshot();
    if (!this.backendSupported()) throw new Error("user_notifications_unavailable");
    if (!policy.enabled) {
      this.closeAll();
      throw new Error("user_notifications_disabled");
    }
    if (!policy.unlocked) {
      this.closeAll();
      throw new Error("user_notifications_locked");
    }

    const requestId = notificationRequestId(args.requestId);
    if (args.silent !== undefined && typeof args.silent !== "boolean") {
      throw new Error("user_notification_payload_invalid");
    }
    const silent = args.silent === undefined ? true : args.silent;
    if (!silent && !policy.soundEnabled) throw new Error("user_notifications_sound_disabled");

    const normalized = normalizeUserNotificationText(args.title, args.body);
    const fingerprint = JSON.stringify([normalized.title, normalized.body ?? null, silent]);
    const existing = this.activeByRequestId.get(requestId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new Error("user_notification_request_conflict");
      }
      return { ...existing.metadata };
    }
    this.pruneSubmissionTimes();
    const now = this.now();
    const minuteCount = this.submissionTimes.filter((time) => now - time < 60_000).length;
    if (
      minuteCount >= USER_NOTIFICATION_MINUTE_LIMIT ||
      this.submissionTimes.length >= USER_NOTIFICATION_HOUR_LIMIT
    ) {
      throw new Error("user_notifications_rate_limited");
    }
    if (this.activeById.size >= MAX_ACTIVE_USER_NOTIFICATIONS) {
      throw new Error("user_notifications_active_limit");
    }

    const metadata: UserNotificationMetadata = {
      notificationId: this.mintNotificationId(),
      createdAt: now,
      submitted: true,
      mediaType: "text/plain",
      titleCodePoints: normalized.titleCodePoints,
      bodyCodePoints: normalized.bodyCodePoints,
      utf8Bytes: normalized.utf8Bytes,
      silent,
    };
    const record: ActiveNotification = { requestId, fingerprint, metadata, handle: null };
    this.activeById.set(metadata.notificationId, record);
    this.activeByRequestId.set(requestId, record);

    let terminalEventEmitted = false;
    let failedDuringShow = false;
    try {
      const rendered = renderNotification(normalized, policy.previewMode, silent);
      record.handle = this.backend!.show(rendered, {
        onActivated: () => {
          if (this.activeById.get(metadata.notificationId) !== record) return;
          this.emitMetadataEvent("activated", metadata);
        },
        onClosed: () => {
          this.remove(record);
          record.handle = null;
          if (terminalEventEmitted) return;
          terminalEventEmitted = true;
          this.emitMetadataEvent("closed", metadata);
        },
        onFailed: () => {
          failedDuringShow = record.handle === null;
          this.remove(record);
          if (terminalEventEmitted) return;
          terminalEventEmitted = true;
          this.safeClose(record);
          this.emitMetadataEvent("delivery-failed", metadata);
        },
      });
      if (!record.handle || typeof record.handle.close !== "function") {
        throw new Error("invalid_notification_handle");
      }
      if (failedDuringShow) {
        this.safeClose(record);
        throw new Error("notification_failed_during_show");
      }
    } catch {
      this.remove(record);
      throw new Error("user_notification_show_failed");
    }
    this.submissionTimes.push(now);
    return { ...metadata };
  }

  private active(): { notifications: UserNotificationMetadata[]; activeCount: number } {
    const policy = this.policySnapshot();
    if (!policy.enabled || !policy.unlocked) this.closeAll();
    const notifications = [...this.activeById.values()]
      .map((record) => ({ ...record.metadata }))
      .sort((a, b) => a.createdAt - b.createdAt);
    return { notifications, activeCount: notifications.length };
  }

  private close(id: string): { notificationId: string; closeRequested: true } {
    const record = this.activeById.get(id);
    if (!record) throw new Error("user_notification_not_active");
    this.remove(record);
    this.safeClose(record);
    return { notificationId: id, closeRequested: true };
  }

  private remove(record: ActiveNotification): void {
    if (this.activeById.get(record.metadata.notificationId) === record) {
      this.activeById.delete(record.metadata.notificationId);
    }
    if (this.activeByRequestId.get(record.requestId) === record) {
      this.activeByRequestId.delete(record.requestId);
    }
    // The fingerprint contains normalized request content solely for live idempotency conflict
    // detection. Erase that reference as soon as the provider relinquishes the notification.
    record.fingerprint = "";
  }

  private safeClose(record: ActiveNotification): void {
    try {
      record.handle?.close();
    } catch {
      // OS removal is best effort and native failures must never leak private platform details.
    }
    record.handle = null;
  }

  private policySnapshot(): {
    enabled: boolean;
    soundEnabled: boolean;
    previewMode: UserNotificationPreviewMode;
    unlocked: boolean;
  } {
    let enabled = false;
    let soundEnabled = false;
    let previewMode: UserNotificationPreviewMode = "generic";
    let unlocked = false;
    try {
      enabled = this.policy.enabled() === true;
      soundEnabled = this.policy.soundEnabled() === true;
      const candidate = this.policy.previewMode();
      if (candidate === "generic" || candidate === "title-only" || candidate === "full") {
        previewMode = candidate;
      }
      unlocked = this.policy.unlocked() === true;
    } catch {
      // A broken or unavailable local policy store fails closed.
    }
    return { enabled, soundEnabled, previewMode, unlocked };
  }

  private backendSupported(): boolean {
    if (!this.backend) return false;
    try {
      return this.backend.isSupported() === true;
    } catch {
      return false;
    }
  }

  private pruneSubmissionTimes(): void {
    const cutoff = this.now() - 60 * 60_000;
    this.submissionTimes = this.submissionTimes.filter((time) => time > cutoff);
  }

  private mintNotificationId(): string {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      let bytes: Uint8Array;
      try {
        bytes = this.secureRandomBytes(16);
      } catch {
        throw new Error("user_notifications_secure_random_unavailable");
      }
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 16) {
        throw new Error("user_notifications_secure_random_unavailable");
      }
      const id = `user-notification-${[...bytes.slice(0, 16)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("")}`;
      if (!this.activeById.has(id)) return id;
    }
    throw new Error("user_notifications_secure_random_unavailable");
  }

  private emitMetadataEvent(
    event: (typeof this.events)[number],
    metadata: UserNotificationMetadata,
  ): void {
    const observedAt = this.now();
    const value: EdgeIntegrationEvent = {
      event,
      payload: {
        notificationId: metadata.notificationId,
        createdAt: metadata.createdAt,
      },
      observedAt,
      id: `${event}:${metadata.notificationId}`,
    };
    for (const listener of this.listeners) {
      try {
        listener(value);
      } catch {
        // Local observers cannot affect OS notification lifecycle.
      }
    }
  }
}

export function normalizeUserNotificationText(
  titleValue: unknown,
  bodyValue: unknown,
): NormalizedNotificationText {
  const title = normalizeNotificationField(titleValue, "title");
  const body = bodyValue === undefined ? undefined : normalizeNotificationField(bodyValue, "body");
  const titleCodePoints = Array.from(title).length;
  const bodyCodePoints = body === undefined ? 0 : Array.from(body).length;
  const titleBytes = notificationUtf8Length(title);
  const bodyBytes = body === undefined ? 0 : notificationUtf8Length(body);
  if (
    titleCodePoints > MAX_USER_NOTIFICATION_TITLE_CODE_POINTS ||
    titleBytes > MAX_USER_NOTIFICATION_TITLE_UTF8_BYTES ||
    bodyCodePoints > MAX_USER_NOTIFICATION_BODY_CODE_POINTS ||
    titleBytes + bodyBytes > MAX_USER_NOTIFICATION_UTF8_BYTES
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

function normalizeNotificationField(value: unknown, field: "title" | "body"): string {
  if (typeof value !== "string") throw new Error("user_notification_payload_invalid");
  const text = value.replace(/\r\n?/gu, "\n").normalize("NFC");
  if (
    !text.trim() ||
    DANGEROUS_NOTIFICATION_CONTROLS.test(text) ||
    (field === "title" && text.includes("\n")) ||
    !Number.isFinite(notificationUtf8Length(text))
  ) {
    throw new Error("user_notification_payload_invalid");
  }
  return text;
}

function renderNotification(
  content: NormalizedNotificationText,
  previewMode: UserNotificationPreviewMode,
  silent: boolean,
): UserNotificationBackendInput {
  if (previewMode === "generic") {
    return {
      title: "CommandAGI",
      body: "CommandAGI needs your attention",
      silent,
    };
  }
  if (previewMode === "title-only") return { title: content.title, silent };
  return {
    title: content.title,
    ...(content.body === undefined ? {} : { body: content.body }),
    silent,
  };
}

function notificationUtf8Length(value: string): number {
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

function notificationRequestId(value: unknown): string {
  if (typeof value !== "string" || !USER_NOTIFICATION_REQUEST_ID.test(value)) {
    throw new Error("user_notification_request_id_invalid");
  }
  return value;
}

function notificationId(value: unknown): string {
  if (typeof value !== "string" || !USER_NOTIFICATION_ID.test(value)) {
    throw new Error("user_notification_id_invalid");
  }
  return value;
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
