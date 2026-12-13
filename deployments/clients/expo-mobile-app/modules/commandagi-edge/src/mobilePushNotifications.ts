import type { EdgeIntegrationProvider } from "@commandagi/host-core";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { AppState, Platform } from "react-native";

const ENROLLMENT_KEY = "commandagi.mobilePushEnrollment.v1";
const ENROLLMENT_VERSION = 1;
const MAX_ENROLLMENT_BYTES = 4_096;
const BOUNDED_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const PROJECT_ID = /^[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{12}$/u;
const EXPO_PUSH_TOKEN = /^(?:Expo|Exponent)PushToken\[[A-Za-z0-9._~+/=-]{1,384}\]$/u;

export type MobilePushPlatform = "ios" | "ipados" | "android";
export type MobilePushPreviewMode = "generic" | "title-only" | "full";
export type MobilePushPermissionStatus =
  | "not-determined"
  | "denied"
  | "authorized"
  | "provisional"
  | "ephemeral";

export interface MobilePushEnrollmentView {
  enrollmentId: string;
  embodimentId: string;
  projectId: string;
  platform: MobilePushPlatform;
  previewMode: MobilePushPreviewMode;
  soundEnabled: boolean;
  status: "active";
  generation: number;
  createdAt: number;
  updatedAt: number;
}

export interface MobilePushEnrollmentInput {
  embodimentId: string;
  projectId: string;
  token: string;
  platform: MobilePushPlatform;
  previewMode: MobilePushPreviewMode;
  soundEnabled: boolean;
}

export interface MobilePushNotificationsBackend {
  enroll(input: MobilePushEnrollmentInput): Promise<MobilePushEnrollmentView>;
  updatePolicy(
    enrollmentId: string,
    policy: { previewMode: MobilePushPreviewMode; soundEnabled: boolean },
  ): Promise<MobilePushEnrollmentView>;
  rotate(
    enrollmentId: string,
    input: { projectId: string; token: string },
  ): Promise<MobilePushEnrollmentView>;
  revoke(enrollmentId: string): Promise<void>;
}

export type MobilePushNotificationConfiguration =
  | { enabled: false }
  | {
      enabled: true;
      embodimentId: string;
      projectId: string;
      previewMode?: MobilePushPreviewMode;
      soundEnabled?: boolean;
    };

export interface MobilePushNotificationsStatus {
  provider: "expo-mobile-push-enrollment";
  platformSupported: boolean;
  available: boolean;
  storageAvailable: boolean;
  permissionGranted: boolean;
  permissionStatus: MobilePushPermissionStatus;
  canAskAgain: boolean;
  ownerEnabled: boolean;
  enrolled: boolean;
  effective: boolean;
  enrollmentId?: string;
  embodimentId?: string;
  projectId?: string;
  platform: MobilePushPlatform | "unsupported";
  previewMode: MobilePushPreviewMode;
  soundEnabled: boolean;
  enrollmentStatus: "disabled" | "active" | "unknown";
  generation?: number;
  delivery: "authenticated-cloud-attempt-best-effort";
  receipts: "none";
  createdAt?: number;
  updatedAt?: number;
}

interface NotificationRuntime {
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
  getExpoPushTokenAsync(options: { projectId: string }): Promise<{ data: string }>;
}

interface SecureStoreRuntime {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export interface MobilePushNotificationsControllerOptions {
  backend?: MobilePushNotificationsBackend | null;
  notifications?: NotificationRuntime;
  secureStore?: SecureStoreRuntime;
  platform?: MobilePushPlatform | "unsupported";
  foreground?: () => boolean;
}

interface PersistedEnrollment extends MobilePushEnrollmentView {
  version: typeof ENROLLMENT_VERSION;
}

interface PermissionSnapshot {
  granted: boolean;
  status: MobilePushPermissionStatus;
  canAskAgain: boolean;
}

/**
 * Installed-app enrollment control for cloud-originated mobile push.
 *
 * The Expo token exists only in a foreground enrollment/rotation stack frame and the injected
 * authenticated backend call. SecureStore and provider status contain only bounded enrollment
 * metadata. Delivery is intentionally absent from this HostClient provider.
 */
export class MobilePushNotificationsController {
  private readonly backend: MobilePushNotificationsBackend | null;
  private readonly notifications: NotificationRuntime;
  private readonly secureStore: SecureStoreRuntime;
  private readonly platform: MobilePushPlatform | "unsupported";
  private readonly foreground: () => boolean;
  private enrollment: PersistedEnrollment | null | undefined;
  private storageAvailable = true;
  private serialized: Promise<void> = Promise.resolve();

  constructor(options: MobilePushNotificationsControllerOptions = {}) {
    this.backend = options.backend ?? null;
    this.notifications = options.notifications ?? (Notifications as NotificationRuntime);
    this.secureStore = options.secureStore ?? (SecureStore as SecureStoreRuntime);
    this.platform = options.platform ?? nativePushPlatform();
    this.foreground = options.foreground ?? (() => AppState.currentState === "active");
  }

  async available(): Promise<boolean> {
    return this.run(async () => {
      await this.load();
      return this.platform !== "unsupported" && this.backend !== null && this.storageAvailable;
    });
  }

  async status(): Promise<MobilePushNotificationsStatus> {
    return this.run(async () => {
      await this.load();
      return this.statusUnsafe();
    });
  }

  async configureFromForeground(
    configuration: MobilePushNotificationConfiguration,
  ): Promise<MobilePushNotificationsStatus> {
    return this.run(async () => {
      await this.load();
      this.requireForeground();
      validateConfiguration(configuration);
      if (!configuration.enabled) {
        await this.revokeUnsafe();
        return this.statusUnsafe();
      }
      this.requireAvailable();
      const platform = this.platform;
      if (platform === "unsupported") throw new Error("mobile_push_unavailable");

      const projectId = parseProjectId(configuration.projectId);
      const embodimentId = boundedId(
        configuration.embodimentId,
        "mobile_push_embodiment_id_invalid",
      );
      const previewMode = configuration.previewMode ?? "generic";
      const soundEnabled = configuration.soundEnabled === true;
      const permission = await this.requestPermission(soundEnabled);
      if (!permission.granted) return this.statusUnsafe(permission);
      const token = await this.fetchToken(projectId);
      const current = this.enrollment ?? null;

      if (current && current.embodimentId === embodimentId && current.platform === platform) {
        let rotated = await this.rotateBackend(current.enrollmentId, projectId, token);
        this.assertScope(rotated, {
          enrollmentId: current.enrollmentId,
          embodimentId,
          projectId,
          platform,
          generationGreaterThan: current.generation,
        });
        const rotatedGeneration = rotated.generation;
        if (rotated.previewMode !== previewMode || rotated.soundEnabled !== soundEnabled) {
          rotated = await this.updateBackendPolicy(current.enrollmentId, previewMode, soundEnabled);
          this.assertScope(rotated, {
            enrollmentId: current.enrollmentId,
            embodimentId,
            projectId,
            platform,
            generationAtLeast: rotatedGeneration,
          });
        }
        await this.save(rotated);
        return this.statusUnsafe(permission);
      }

      const enrolled = await this.enrollBackend({
        embodimentId,
        projectId,
        token,
        platform,
        previewMode,
        soundEnabled,
      });
      try {
        this.assertScope(enrolled, { embodimentId, projectId, platform });
      } catch {
        await this.backend!.revoke(enrolled.enrollmentId).catch(() => {});
        throw new Error("mobile_push_enrollment_response_invalid");
      }
      try {
        await this.save(enrolled);
      } catch {
        await this.backend!.revoke(enrolled.enrollmentId).catch(() => {});
        this.enrollment = current;
        throw new Error("mobile_push_enrollment_storage_failed");
      }
      if (current) {
        try {
          await this.backend!.revoke(current.enrollmentId);
        } catch {
          await this.backend!.revoke(enrolled.enrollmentId).catch(() => {});
          await this.save(current).catch(() => {
            this.enrollment = current;
          });
          throw new Error("mobile_push_enrollment_replace_failed");
        }
      }
      return this.statusUnsafe(permission);
    });
  }

  /** Foreground owner rotation; checks existing permission and never opens an OS prompt. */
  async rotateFromForeground(projectId?: string): Promise<MobilePushNotificationsStatus> {
    return this.run(async () => {
      await this.load();
      this.requireForeground();
      this.requireAvailable();
      const current = this.enrollment;
      if (!current) throw new Error("mobile_push_not_enrolled");
      const permission = await this.permissionSnapshot();
      if (!permission.granted) throw new Error("mobile_push_permission_required");
      const nextProjectId = projectId === undefined ? current.projectId : parseProjectId(projectId);
      const token = await this.fetchToken(nextProjectId);
      const rotated = await this.rotateBackend(current.enrollmentId, nextProjectId, token);
      this.assertScope(rotated, {
        enrollmentId: current.enrollmentId,
        embodimentId: current.embodimentId,
        projectId: nextProjectId,
        platform: current.platform,
        generationGreaterThan: current.generation,
      });
      await this.save(rotated);
      return this.statusUnsafe(permission);
    });
  }

  /**
   * Non-prompting foreground refresh for app/account activation. It rotates the server token even
   * when Expo returns the same value; no token or stable token fingerprint is retained locally.
   */
  async refresh(): Promise<MobilePushNotificationsStatus> {
    return this.rotateFromForeground();
  }

  /** Sign-out boundary. Revocation must succeed before owner-scoped metadata is forgotten. */
  async reset(): Promise<void> {
    await this.run(async () => {
      await this.load();
      await this.revokeUnsafe();
    });
  }

  async call(operation: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (operation === "status") {
      rejectExactArgs(args, []);
      return this.status();
    }
    if (operation === "authorize" || operation === "disconnect" || operation === "rotate") {
      throw new Error("user_initiated_operation_required");
    }
    throw new Error("unsupported_mobile_push_notifications_operation");
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.serialized.then(operation, operation);
    this.serialized = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async load(): Promise<void> {
    if (this.enrollment !== undefined) return;
    let value: string | null;
    try {
      value = await this.secureStore.getItemAsync(ENROLLMENT_KEY);
    } catch {
      this.enrollment = null;
      this.storageAvailable = false;
      return;
    }
    if (!value) {
      this.enrollment = null;
      return;
    }
    if (utf8Length(value) > MAX_ENROLLMENT_BYTES) {
      this.enrollment = null;
      this.storageAvailable = false;
      return;
    }
    try {
      this.enrollment = normalizeEnrollment(JSON.parse(value));
      if (!this.enrollment) this.storageAvailable = false;
    } catch {
      this.enrollment = null;
      this.storageAvailable = false;
    }
  }

  private async save(view: MobilePushEnrollmentView): Promise<void> {
    const normalized = normalizeEnrollment({ ...view, version: ENROLLMENT_VERSION });
    if (!normalized) throw new Error("mobile_push_enrollment_response_invalid");
    const value = JSON.stringify(normalized);
    if (utf8Length(value) > MAX_ENROLLMENT_BYTES) {
      throw new Error("mobile_push_enrollment_storage_failed");
    }
    try {
      await this.secureStore.setItemAsync(ENROLLMENT_KEY, value);
    } catch {
      this.storageAvailable = false;
      throw new Error("mobile_push_enrollment_storage_failed");
    }
    this.enrollment = normalized;
    this.storageAvailable = true;
  }

  private async revokeUnsafe(): Promise<void> {
    if (!this.storageAvailable) throw new Error("mobile_push_enrollment_state_unknown");
    const current = this.enrollment ?? null;
    if (current) {
      this.requireAvailable();
      try {
        await this.backend!.revoke(current.enrollmentId);
      } catch {
        throw new Error("mobile_push_revocation_failed");
      }
    }
    try {
      await this.secureStore.deleteItemAsync(ENROLLMENT_KEY);
    } catch {
      this.storageAvailable = false;
      throw new Error("mobile_push_enrollment_storage_failed");
    }
    this.enrollment = null;
    this.storageAvailable = true;
  }

  private async statusUnsafe(
    knownPermission?: PermissionSnapshot,
  ): Promise<MobilePushNotificationsStatus> {
    const permission = knownPermission ?? (await this.permissionSnapshot());
    const enrollment = this.enrollment ?? null;
    const platformSupported = this.platform !== "unsupported";
    const ownerEnabled = enrollment?.status === "active";
    return {
      provider: "expo-mobile-push-enrollment",
      platformSupported,
      available: platformSupported && this.backend !== null && this.storageAvailable,
      storageAvailable: this.storageAvailable,
      permissionGranted: permission.granted,
      permissionStatus: permission.status,
      canAskAgain: permission.canAskAgain,
      ownerEnabled,
      enrolled: ownerEnabled,
      effective: ownerEnabled && permission.granted,
      ...(enrollment
        ? {
            enrollmentId: enrollment.enrollmentId,
            embodimentId: enrollment.embodimentId,
            projectId: enrollment.projectId,
            generation: enrollment.generation,
            createdAt: enrollment.createdAt,
            updatedAt: enrollment.updatedAt,
          }
        : {}),
      platform: enrollment?.platform ?? this.platform,
      previewMode: enrollment?.previewMode ?? "generic",
      soundEnabled: ownerEnabled && enrollment?.soundEnabled === true,
      enrollmentStatus: !this.storageAvailable ? "unknown" : ownerEnabled ? "active" : "disabled",
      delivery: "authenticated-cloud-attempt-best-effort",
      receipts: "none",
    };
  }

  private async requestPermission(soundEnabled: boolean): Promise<PermissionSnapshot> {
    let permission: Notifications.NotificationPermissionsStatus;
    try {
      permission = await this.notifications.requestPermissionsAsync({
        ios: {
          allowAlert: true,
          allowBadge: false,
          allowSound: soundEnabled,
          allowCriticalAlerts: false,
          allowDisplayInCarPlay: false,
          allowProvisional: false,
        },
        android: {},
      });
    } catch {
      throw new Error("mobile_push_permission_failed");
    }
    return this.permissionSnapshot(permission);
  }

  private async permissionSnapshot(
    known?: Notifications.NotificationPermissionsStatus,
  ): Promise<PermissionSnapshot> {
    if (this.platform === "unsupported") {
      return { granted: false, status: "denied", canAskAgain: false };
    }
    let permission = known;
    if (!permission) {
      try {
        permission = await this.notifications.getPermissionsAsync();
      } catch {
        return { granted: false, status: "denied", canAskAgain: false };
      }
    }
    if (this.platform === "ios" || this.platform === "ipados") {
      const authorization = permission.ios?.status;
      const ios = this.notifications.IosAuthorizationStatus;
      const status: MobilePushPermissionStatus =
        authorization === ios.AUTHORIZED
          ? "authorized"
          : authorization === ios.PROVISIONAL
            ? "provisional"
            : authorization === ios.EPHEMERAL
              ? "ephemeral"
              : authorization === ios.NOT_DETERMINED
                ? "not-determined"
                : "denied";
      return {
        granted: status === "authorized" || status === "provisional" || status === "ephemeral",
        status,
        canAskAgain: permission.canAskAgain === true,
      };
    }
    const granted = permission.granted === true || permission.status === "granted";
    return {
      granted,
      status: granted
        ? "authorized"
        : permission.status === "undetermined"
          ? "not-determined"
          : "denied",
      canAskAgain: permission.canAskAgain === true,
    };
  }

  private async fetchToken(projectId: string): Promise<string> {
    let token: unknown;
    try {
      token = (await this.notifications.getExpoPushTokenAsync({ projectId })).data;
    } catch {
      throw new Error("mobile_push_token_unavailable");
    }
    if (typeof token !== "string" || !EXPO_PUSH_TOKEN.test(token)) {
      throw new Error("mobile_push_token_unavailable");
    }
    return token;
  }

  private async enrollBackend(input: MobilePushEnrollmentInput): Promise<MobilePushEnrollmentView> {
    try {
      const raw = await this.backend!.enroll(input);
      try {
        return normalizeBackendView(raw);
      } catch {
        const enrollmentId = record(raw).enrollmentId;
        if (typeof enrollmentId === "string" && BOUNDED_ID.test(enrollmentId)) {
          await this.backend!.revoke(enrollmentId).catch(() => {});
        }
        throw new Error("mobile_push_enrollment_response_invalid");
      }
    } catch (error) {
      if (error instanceof Error && error.message === "mobile_push_enrollment_response_invalid") {
        throw error;
      }
      throw new Error("mobile_push_enrollment_failed");
    }
  }

  private async rotateBackend(
    enrollmentId: string,
    projectId: string,
    token: string,
  ): Promise<MobilePushEnrollmentView> {
    try {
      return normalizeBackendView(await this.backend!.rotate(enrollmentId, { projectId, token }));
    } catch (error) {
      if (error instanceof Error && error.message === "mobile_push_enrollment_response_invalid") {
        throw error;
      }
      throw new Error("mobile_push_rotation_failed");
    }
  }

  private async updateBackendPolicy(
    enrollmentId: string,
    previewMode: MobilePushPreviewMode,
    soundEnabled: boolean,
  ): Promise<MobilePushEnrollmentView> {
    try {
      return normalizeBackendView(
        await this.backend!.updatePolicy(enrollmentId, { previewMode, soundEnabled }),
      );
    } catch (error) {
      if (error instanceof Error && error.message === "mobile_push_enrollment_response_invalid") {
        throw error;
      }
      throw new Error("mobile_push_policy_update_failed");
    }
  }

  private assertScope(
    value: MobilePushEnrollmentView,
    expected: {
      enrollmentId?: string;
      embodimentId: string;
      projectId: string;
      platform: MobilePushPlatform;
      generationGreaterThan?: number;
      generationAtLeast?: number;
    },
  ): void {
    if (
      (expected.enrollmentId !== undefined && value.enrollmentId !== expected.enrollmentId) ||
      value.embodimentId !== expected.embodimentId ||
      value.projectId !== expected.projectId ||
      value.platform !== expected.platform ||
      (expected.generationGreaterThan !== undefined &&
        value.generation <= expected.generationGreaterThan) ||
      (expected.generationAtLeast !== undefined && value.generation < expected.generationAtLeast) ||
      value.status !== "active"
    ) {
      throw new Error("mobile_push_enrollment_response_invalid");
    }
  }

  private requireForeground(): void {
    if (!this.foreground()) throw new Error("mobile_push_not_foreground");
  }

  private requireAvailable(): void {
    if (this.platform === "unsupported" || !this.backend || !this.storageAvailable) {
      throw new Error("mobile_push_unavailable");
    }
  }
}

export class ExpoMobilePushNotificationsShim implements EdgeIntegrationProvider {
  readonly id = "mobile-push-notifications";
  readonly shim = "mobile-push-notifications/expo";

  constructor(private readonly controller: MobilePushNotificationsController) {}

  available(): Promise<boolean> {
    return this.controller.available();
  }

  call(operation: string, args: Record<string, unknown> = {}): Promise<unknown> {
    return this.controller.call(operation, args);
  }
}

let mobilePushController: MobilePushNotificationsController | null = null;

export function configureMobilePushNotificationsController(
  options: MobilePushNotificationsControllerOptions,
): MobilePushNotificationsController {
  mobilePushController = new MobilePushNotificationsController(options);
  return mobilePushController;
}

export function getMobilePushNotificationsController(): MobilePushNotificationsController {
  return (mobilePushController ??= new MobilePushNotificationsController());
}

export function setMobilePushNotificationsControllerForTests(
  value: MobilePushNotificationsController | null,
): void {
  mobilePushController = value;
}

export function makeMobilePushNotificationEdgeIntegrations(): EdgeIntegrationProvider[] {
  return Platform.OS === "android" || Platform.OS === "ios"
    ? [new ExpoMobilePushNotificationsShim(getMobilePushNotificationsController())]
    : [];
}

export function configureMobilePushNotificationsFromForeground(
  configuration: MobilePushNotificationConfiguration,
): Promise<MobilePushNotificationsStatus> {
  return getMobilePushNotificationsController().configureFromForeground(configuration);
}

export function mobilePushNotificationsStatus(): Promise<MobilePushNotificationsStatus> {
  return getMobilePushNotificationsController().status();
}

export function rotateMobilePushNotificationEnrollmentFromForeground(
  projectId?: string,
): Promise<MobilePushNotificationsStatus> {
  return getMobilePushNotificationsController().rotateFromForeground(projectId);
}

export function refreshMobilePushNotificationEnrollment(): Promise<MobilePushNotificationsStatus> {
  return getMobilePushNotificationsController().refresh();
}

export function resetMobilePushNotificationEnrollment(): Promise<void> {
  return getMobilePushNotificationsController().reset();
}

function validateConfiguration(value: MobilePushNotificationConfiguration): void {
  if (!value || typeof value !== "object" || typeof value.enabled !== "boolean") {
    throw new Error("mobile_push_configuration_invalid");
  }
  const keys = Object.keys(value);
  if (!value.enabled) {
    if (keys.some((key) => key !== "enabled")) {
      throw new Error("mobile_push_configuration_invalid");
    }
    return;
  }
  if (
    keys.some(
      (key) =>
        !["enabled", "embodimentId", "projectId", "previewMode", "soundEnabled"].includes(key),
    ) ||
    typeof value.embodimentId !== "string" ||
    typeof value.projectId !== "string" ||
    (value.previewMode !== undefined && !isPreviewMode(value.previewMode)) ||
    (value.soundEnabled !== undefined && typeof value.soundEnabled !== "boolean")
  ) {
    throw new Error("mobile_push_configuration_invalid");
  }
}

function normalizeBackendView(value: unknown): MobilePushEnrollmentView {
  const normalized = normalizeEnrollment({ ...record(value), version: ENROLLMENT_VERSION });
  if (!normalized) throw new Error("mobile_push_enrollment_response_invalid");
  const { version: _version, ...view } = normalized;
  return view;
}

function normalizeEnrollment(value: unknown): PersistedEnrollment | null {
  const raw = record(value);
  if (
    raw.version !== ENROLLMENT_VERSION ||
    typeof raw.enrollmentId !== "string" ||
    !BOUNDED_ID.test(raw.enrollmentId) ||
    typeof raw.embodimentId !== "string" ||
    !BOUNDED_ID.test(raw.embodimentId) ||
    typeof raw.projectId !== "string" ||
    !PROJECT_ID.test(raw.projectId) ||
    !isPlatform(raw.platform) ||
    !isPreviewMode(raw.previewMode) ||
    typeof raw.soundEnabled !== "boolean" ||
    raw.status !== "active" ||
    !positiveInteger(raw.generation) ||
    !timestamp(raw.createdAt) ||
    !timestamp(raw.updatedAt) ||
    raw.updatedAt < raw.createdAt
  ) {
    return null;
  }
  return {
    version: ENROLLMENT_VERSION,
    enrollmentId: raw.enrollmentId,
    embodimentId: raw.embodimentId,
    projectId: raw.projectId,
    platform: raw.platform,
    previewMode: raw.previewMode,
    soundEnabled: raw.soundEnabled,
    status: "active",
    generation: raw.generation,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

function boundedId(value: unknown, error: string): string {
  if (typeof value !== "string" || !BOUNDED_ID.test(value)) throw new Error(error);
  return value;
}

function parseProjectId(value: unknown): string {
  if (typeof value !== "string" || !PROJECT_ID.test(value)) {
    throw new Error("mobile_push_project_id_invalid");
  }
  return value;
}

function isPlatform(value: unknown): value is MobilePushPlatform {
  return value === "ios" || value === "ipados" || value === "android";
}

function isPreviewMode(value: unknown): value is MobilePushPreviewMode {
  return value === "generic" || value === "title-only" || value === "full";
}

function timestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function rejectExactArgs(args: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(args).some((key) => !allowed.includes(key))) {
    throw new Error("mobile_push_payload_unsupported");
  }
}

function nativePushPlatform(): MobilePushPlatform | "unsupported" {
  if (Platform.OS === "android") return "android";
  if (Platform.OS === "ios") return Platform.isPad ? "ipados" : "ios";
  return "unsupported";
}

function utf8Length(value: string): number {
  let length = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) continue;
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
