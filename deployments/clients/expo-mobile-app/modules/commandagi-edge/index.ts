/**
 * Compile-target bindings for embodiment-consented capabilities whose intelligence remains in the cloud.
 *
 * The semantic integration ids are platform-neutral. This package supplies concrete React Native
 * shims and keeps foreground authorization methods out of the remotely callable provider path.
 */
import type { EdgeIntegrationEvent, EdgeIntegrationProvider } from "@commandagi/host-core";
import { Platform } from "react-native";
import type { BleManager as BleManagerType, Characteristic, Device } from "react-native-ble-plx";
import {
  makeAndroidAccessibilityEdgeIntegrations,
  type AndroidAccessibilityEdgeOptions,
} from "./src/accessibility";
import {
  getNativeModule,
  type EmbodimentContextSnapshot,
  type EdgeNotification,
  type NotificationCenterStatus,
  type NotificationReplyAction,
} from "./src/CommandagiEdgeModule";
import { ExpoEmbodimentLocationShim } from "./src/location";
import { makeAndroidMediaSessionEdgeIntegrations } from "./src/mediaSession";
import { makeMobileCameraEdgeIntegrations } from "./src/camera";
import { makeMobileFileEdgeIntegrations } from "./src/files";
import { makeMobilePhotoPickerEdgeIntegrations } from "./src/photoPicker";
import { makeMobilePushNotificationEdgeIntegrations } from "./src/mobilePushNotifications";
import { makeSystemMessagingEdgeIntegrations } from "./src/messaging";
import { makePersonalDataEdgeIntegrations } from "./src/personalData";
import { makePhoneTelephonyEdgeIntegrations } from "./src/telephony";
import {
  makeRealtimeVoiceEdgeIntegrations,
  type MobileHostAudioOptions,
} from "./src/realtimeVoice";
import {
  makeMobileScreenEdgeIntegrations,
  type MobileHostScreenOptions,
} from "./src/screenContext";
import { makeMobileShareEdgeIntegrations } from "./src/share";
import { makeMobileUserNotificationEdgeIntegrations } from "./src/userNotifications";
import {
  configureNearbyHardware as configureNearbyHardwareController,
  getNearbyHardwareController as getConfiguredNearbyHardwareController,
  makeNearbyHardwareEdgeIntegrations,
  type NearbyHardwareAdapter,
  type NearbyHardwareLocalCandidate,
  type NearbyHardwareLocalConnection,
  type NearbyHardwareLocalInspection,
  type NearbyHardwareSelectedCharacteristic,
  type NearbyHardwareSessionLossReason,
} from "./src/nearbyHardware";

export {
  AndroidAccessibilityEdgeShim,
  edgeStatus as androidAccessibilityEdgeStatus,
  makeAndroidAccessibilityEdgeIntegrations,
  parseInteraction as parseAndroidAccessibilityInteraction,
  type AndroidAccessibilityEdgeOptions,
  type AndroidAccessibilityEdgeStatus,
} from "./src/accessibility";
export {
  CAMERA_CAPTURE_GRANT_TTL_MS,
  CAMERA_CAPTURE_PROPOSAL_TTL_MS,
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
  stageCameraCaptureProposal,
  subscribePendingCameraCaptureProposal,
  type CameraCaptureGrantMetadata,
  type MobileVisibleCameraBackend,
  type PendingCameraCaptureProposal,
} from "./src/camera";
export {
  DOCUMENT_GRANT_TTL_MS,
  DOCUMENT_PICK_PROPOSAL_TTL_MS,
  MAX_DOCUMENT_BYTES,
  MobileDocumentPickerShim,
  consumeSelectedDocumentGrant,
  dismissPendingDocumentPickProposal,
  getPendingDocumentPickProposal,
  makeMobileFileEdgeIntegrations,
  mobileDocumentPickerStatus,
  openPendingDocumentPickerFromForeground,
  pickDocumentFromForeground,
  stageDocumentPickProposal,
  subscribePendingDocumentPickProposal,
  type MobileDocumentPickerStatus,
  type PendingDocumentPickProposal,
  type PendingDocumentPickProposalMetadata,
  type SelectedDocumentGrantMetadata,
} from "./src/files";
export {
  MAX_PHOTO_SELECTION_BYTES,
  MobilePhotoPickerShim,
  PHOTO_PICK_PROPOSAL_TTL_MS,
  PHOTO_SELECTION_GRANT_TTL_MS,
  consumePhotoSelectionGrant,
  dismissPendingPhotoPickProposal,
  getPendingPhotoPickProposal,
  makeMobilePhotoPickerEdgeIntegrations,
  mobilePhotoPickerStatus,
  openPendingPhotoPickerFromForeground,
  pickPhotoFromForeground,
  stagePhotoPickProposal,
  subscribePendingPhotoPickProposal,
  type MobilePhotoPickerStatus,
  type PendingPhotoPickProposal,
  type PendingPhotoPickProposalMetadata,
  type PhotoSelectionGrantMetadata,
} from "./src/photoPicker";
export {
  __setNativeModuleForTests,
  getNativeModule,
  type AndroidMediaPlaybackState,
  type AndroidMediaSession,
  type AndroidMediaSessionSnapshot,
  type AndroidMediaSessionStatus,
  type AndroidMediaTransportAction,
  type CommandagiEdgeNativeModule,
  type EmbodimentContextSnapshot,
  type EdgeNotification,
  type NotificationCenterStatus,
  type NotificationReplyAction,
} from "./src/CommandagiEdgeModule";
export {
  authorizeEmbodimentLocation,
  currentEmbodimentLocation,
  embodimentLocationStatus,
  disconnectEmbodimentLocation,
  ExpoEmbodimentLocationShim,
  type EmbodimentLocationSnapshot,
  type EmbodimentLocationStatus,
} from "./src/location";
export {
  AndroidMediaSessionShim,
  MAX_ANDROID_MEDIA_POSITION_MS,
  MAX_ANDROID_MEDIA_SESSIONS,
  MAX_ANDROID_MEDIA_TEXT,
  androidMediaSessionStatus,
  authorizeAndroidMediaSessions,
  edgeMediaStatus,
  makeAndroidMediaSessionEdgeIntegrations,
  normalizeMediaSnapshot,
  normalizeMediaStatus,
  parseMediaTransport,
  stopAndroidMediaSessionSharing,
  type AndroidMediaEdgeStatus,
} from "./src/mediaSession";
export {
  ExpoMobilePushNotificationsShim,
  MobilePushNotificationsController,
  configureMobilePushNotificationsController,
  configureMobilePushNotificationsFromForeground,
  getMobilePushNotificationsController,
  makeMobilePushNotificationEdgeIntegrations,
  mobilePushNotificationsStatus,
  refreshMobilePushNotificationEnrollment,
  resetMobilePushNotificationEnrollment,
  rotateMobilePushNotificationEnrollmentFromForeground,
  setMobilePushNotificationsControllerForTests,
  type MobilePushEnrollmentInput,
  type MobilePushEnrollmentView,
  type MobilePushNotificationConfiguration,
  type MobilePushNotificationsBackend,
  type MobilePushNotificationsControllerOptions,
  type MobilePushNotificationsStatus,
  type MobilePushPermissionStatus,
  type MobilePushPlatform,
  type MobilePushPreviewMode,
} from "./src/mobilePushNotifications";
export {
  AndroidCalendarProviderShim,
  AndroidContactsShim,
  AppleCalendarRemindersShim,
  AppleContactsShim,
  authorizeCalendarReminders,
  authorizeContacts,
  calendarRemindersStatus,
  contactsStatus,
  disconnectCalendarReminders,
  disconnectContacts,
  makePersonalDataEdgeIntegrations,
  normalizeContact,
  pickContactsFromForeground,
  type EdgeContact,
  type PersonalDataStatus,
} from "./src/personalData";
export {
  approvePendingEdgeActionHandoff,
  dismissPendingEdgeActionHandoff,
  getPendingEdgeActionHandoff,
  replacePendingEdgeActionHandoff,
  subscribePendingEdgeActionHandoff,
  type EdgeActionDisplaySummary,
  type EdgeActionHandoff,
  type EdgeActionHandoffDismissReason,
  type EdgeActionHandoffInput,
} from "./src/edgeActionHandoff";
export {
  MESSAGE_COMPOSE_PROPOSAL_TTL_MS,
  MobileSystemMessagingShim,
  buildSystemMessageComposeUri,
  dismissPendingMessageComposeProposal,
  getPendingMessageComposeProposal,
  makeSystemMessagingEdgeIntegrations,
  normalizeMessageBody,
  normalizeMessageLabel,
  openPendingMessageComposeFromForeground,
  subscribePendingMessageComposeProposal,
  systemMessagingStatus,
  type PendingMessageComposeProposal,
  type PendingMessageComposeProposalMetadata,
  type SystemMessagingStatus,
} from "./src/messaging";
export {
  DIAL_PROPOSAL_TTL_MS,
  MobileDialerShim,
  dialPendingProposalFromForeground,
  dismissPendingDialProposal,
  getPendingDialProposal,
  makePhoneTelephonyEdgeIntegrations,
  normalizeProposedDialNumber,
  phoneTelephonyStatus,
  subscribePendingDialProposal,
  type PendingDialProposal,
  type PhoneTelephonyStatus,
} from "./src/telephony";
export {
  MobileHostAudioVoiceShim,
  makeRealtimeVoiceEdgeIntegrations,
  mobileHostAudioStatus,
  type MobileHostAudioOptions,
  type MobileHostAudioStatus,
} from "./src/realtimeVoice";
export {
  MAX_SCREEN_SNAPSHOT_BYTES,
  MobileHostScreenShim,
  makeMobileScreenEdgeIntegrations,
  mobileHostScreenStatus,
  type MobileHostScreenOptions,
  type MobileHostScreenStatus,
} from "./src/screenContext";
export {
  MobileShareSheetShim,
  SHARE_PROPOSAL_TTL_MS,
  WhatsAppConsumerMobileShareSheetShim,
  buildMobileShareContent,
  dismissPendingShareProposal,
  getPendingShareProposal,
  makeMobileShareEdgeIntegrations,
  mobileShareSheetStatus,
  normalizeShareText,
  normalizeShareTitle,
  normalizeShareUrl,
  openPendingShareFromForeground,
  stageMobileShareProposal,
  subscribePendingShareProposal,
  type MobileShareProposalContext,
  type MobileShareSheetStatus,
  type PendingShareProposal,
  type PendingShareProposalMetadata,
} from "./src/share";
export {
  MAX_ACTIVE_MOBILE_USER_NOTIFICATIONS,
  MAX_MOBILE_USER_NOTIFICATION_BODY_CODE_POINTS,
  MAX_MOBILE_USER_NOTIFICATION_TITLE_CODE_POINTS,
  MAX_MOBILE_USER_NOTIFICATION_TITLE_UTF8_BYTES,
  MAX_MOBILE_USER_NOTIFICATION_UTF8_BYTES,
  MOBILE_USER_NOTIFICATION_CHANNEL_ID,
  MOBILE_USER_NOTIFICATION_HOUR_LIMIT,
  MOBILE_USER_NOTIFICATION_MINUTE_LIMIT,
  MobileLocalUserNotificationsShim,
  MobileUserNotificationsController,
  configureMobileUserNotificationsFromForeground,
  disposeMobileUserNotifications,
  getMobileUserNotificationsController,
  handleOwnedUserNotificationResponse,
  installMobileUserNotificationForegroundHandler,
  makeMobileUserNotificationEdgeIntegrations,
  mobileUserNotificationsStatus,
  normalizeMobileUserNotificationText,
  resetMobileUserNotifications,
  setMobileUserNotificationsControllerForTests,
  type MobileUserNotificationConfiguration,
  type MobileUserNotificationMetadata,
  type MobileUserNotificationPermissionStatus,
  type MobileUserNotificationPreviewMode,
  type MobileUserNotificationsControllerOptions,
  type MobileUserNotificationsStatus,
} from "./src/userNotifications";
export {
  MAX_NEARBY_HARDWARE_CAPABILITIES,
  MAX_NEARBY_HARDWARE_EVENTS_PER_SECOND,
  MAX_NEARBY_HARDWARE_VALUE_BYTES,
  NEARBY_HARDWARE_SESSION_TTL_MS,
  MobileNearbyHardwareShim,
  NearbyHardwareController,
  connectNearbyHardwareFromForeground,
  disconnectNearbyHardware,
  inspectNearbyHardwareFromForeground,
  makeNearbyHardwareEdgeIntegrations,
  nearbyHardwareStatus,
  scanNearbyHardwareFromForeground,
  setNearbyHardwareControllerForTests,
  type NearbyHardwareAdapter,
  type NearbyHardwareCapabilityStatus,
  type NearbyHardwareControllerOptions,
  type NearbyHardwareLocalCandidate,
  type NearbyHardwareLocalCharacteristic,
  type NearbyHardwareLocalConnection,
  type NearbyHardwareLocalInspection,
  type NearbyHardwareSelectedCharacteristic,
  type NearbyHardwareSessionLossReason,
  type NearbyHardwareSessionStatus,
  type NearbyHardwareStatus,
} from "./src/nearbyHardware";

const BLE_SCAN_MS = 6_000;

interface InspectedBleCharacteristic {
  selectionId: string;
  serviceUuid: string;
  characteristicUuid: string;
  readable: boolean;
  notifiable: boolean;
}

interface NativeAppStateRuntime {
  currentState: string | null;
  addEventListener(type: "change", listener: (state: string) => void): { remove(): void };
}

interface NativePermissionsAndroidRuntime {
  PERMISSIONS: { BLUETOOTH_SCAN: string; BLUETOOTH_CONNECT: string };
  RESULTS: { GRANTED: string };
  check(permission: string): Promise<boolean>;
  requestMultiple(permissions: string[]): Promise<Record<string, string>>;
}

/**
 * react-native-ble-plx transport for the policy-bearing nearby-hardware controller.
 *
 * This class deliberately has no write method. Device ids and GATT UUIDs live only in its temporary
 * inspection map and the visible local route; the controller replaces them with opaque capabilities
 * before anything can cross the Host edge-integration boundary.
 */
class ReactNativeBleReadAdapter implements NearbyHardwareAdapter {
  private readonly manager: BleManagerType;
  private inspectedEmbodimentId: string | null = null;
  private inspected = new Map<string, InspectedBleCharacteristic>();
  private inspectionSequence = 0;
  private cancelScan: (() => void) | null = null;
  private localConnectionId: string | null = null;

  constructor() {
    const nativeBle = require("react-native-ble-plx") as {
      BleManager: new () => BleManagerType;
    };
    this.manager = new nativeBle.BleManager();
  }

  async available(): Promise<boolean> {
    if (!isMobileRuntime()) return false;
    try {
      return (await this.manager.state()) !== "Unsupported";
    } catch {
      return false;
    }
  }

  async permissionGranted(): Promise<boolean> {
    if (!isMobileRuntime()) return false;
    if (Platform.OS === "android") {
      try {
        const permissions = nativePermissionsAndroid();
        if (!permissions) return false;
        const [scan, connect] = await Promise.all([
          permissions.check(permissions.PERMISSIONS.BLUETOOTH_SCAN),
          permissions.check(permissions.PERMISSIONS.BLUETOOTH_CONNECT),
        ]);
        return scan && connect;
      } catch {
        return false;
      }
    }
    try {
      const state = await this.manager.state();
      return state === "PoweredOn" || state === "PoweredOff" || state === "Resetting";
    } catch {
      return false;
    }
  }

  async scanFromForeground(): Promise<NearbyHardwareLocalCandidate[]> {
    await ensureNearbyBluetoothPermission();
    requireActiveMobileApp();
    this.clearInspection();
    this.cancelScan?.();
    const found = new Map<string, NearbyHardwareLocalCandidate>();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.manager.stopDeviceScan();
        this.cancelScan = null;
        if (error) reject(error);
        else resolve([...found.values()]);
      };
      const timer = setTimeout(() => finish(), BLE_SCAN_MS);
      this.cancelScan = () => finish(new Error("nearby_hardware_local_flow_cancelled"));
      try {
        this.manager.startDeviceScan(null, { allowDuplicates: false }, (error, embodiment) => {
          if (error) {
            finish(error);
            return;
          }
          if (!embodiment || found.has(embodiment.id)) return;
          found.set(embodiment.id, {
            embodimentId: embodiment.id,
            name: embodiment.name ?? embodiment.localName ?? null,
            rssi: typeof embodiment.rssi === "number" ? embodiment.rssi : null,
          });
        });
      } catch (error) {
        finish(error);
      }
    });
  }

  async inspectFromForeground(embodimentId: string): Promise<NearbyHardwareLocalInspection> {
    await ensureNearbyBluetoothPermission();
    requireActiveMobileApp();
    this.cancelScan?.();
    this.clearInspection();
    let embodiment: Device | null = null;
    this.localConnectionId = embodimentId;
    try {
      embodiment = await this.manager.connectToDevice(embodimentId, { requestMTU: 512 });
      requireActiveMobileApp();
      await embodiment.discoverAllServicesAndCharacteristics();
      requireActiveMobileApp();
      const discovered = await enumerateBleCharacteristics(embodiment);
      const characteristics = discovered
        .filter(({ characteristic }) => isReadable(characteristic) || isNotifiable(characteristic))
        .map(({ serviceUuid, characteristicUuid, characteristic }) => {
          const selectionId = `local-ble-selection-${++this.inspectionSequence}`;
          const local: InspectedBleCharacteristic = {
            selectionId,
            serviceUuid,
            characteristicUuid,
            readable: isReadable(characteristic),
            notifiable: isNotifiable(characteristic),
          };
          this.inspected.set(selectionId, local);
          return { ...local };
        });
      this.inspectedEmbodimentId = embodimentId;
      return { embodimentId, characteristics };
    } finally {
      if (this.localConnectionId === embodimentId) this.localConnectionId = null;
      if (embodiment) await embodiment.cancelConnection().catch(() => {});
    }
  }

  async connectFromForeground(
    embodimentId: string,
    selectionIds: readonly string[],
  ): Promise<NearbyHardwareLocalConnection> {
    await ensureNearbyBluetoothPermission();
    requireActiveMobileApp();
    this.cancelScan?.();
    if (this.inspectedEmbodimentId !== embodimentId)
      throw new Error("nearby_hardware_selection_stale");
    const selected = selectionIds.map((selectionId) => this.inspected.get(selectionId) ?? null);
    if (selected.some((item) => item === null)) {
      throw new Error("nearby_hardware_selection_stale");
    }

    let embodiment: Device | null = null;
    this.localConnectionId = embodimentId;
    try {
      embodiment = await this.manager.connectToDevice(embodimentId, { requestMTU: 512 });
      requireActiveMobileApp();
      await embodiment.discoverAllServicesAndCharacteristics();
      requireActiveMobileApp();
      const discovered = await enumerateBleCharacteristics(embodiment);
      const claimed = new Set<Characteristic>();
      const characteristics: NearbyHardwareSelectedCharacteristic[] = [];
      for (const requested of selected) {
        const match = discovered.find(
          ({ serviceUuid, characteristicUuid, characteristic }) =>
            !claimed.has(characteristic) &&
            serviceUuid.toLowerCase() === requested!.serviceUuid.toLowerCase() &&
            characteristicUuid.toLowerCase() === requested!.characteristicUuid.toLowerCase() &&
            (isReadable(characteristic) || isNotifiable(characteristic)),
        );
        if (!match) throw new Error("nearby_hardware_characteristic_changed");
        claimed.add(match.characteristic);
        characteristics.push({
          handle: match.characteristic,
          readable: requested!.readable && isReadable(match.characteristic),
          notifiable: requested!.notifiable && isNotifiable(match.characteristic),
        });
      }
      const connection = { embodiment, characteristics };
      embodiment = null;
      this.clearInspection();
      return connection;
    } finally {
      if (this.localConnectionId === embodimentId) this.localConnectionId = null;
      if (embodiment) await embodiment.cancelConnection().catch(() => {});
    }
  }

  async cancelLocalOperations(): Promise<void> {
    this.cancelScan?.();
    const embodimentId = this.localConnectionId;
    this.localConnectionId = null;
    this.clearInspection();
    if (embodimentId) await this.manager.cancelDeviceConnection(embodimentId).catch(() => {});
  }

  connected(embodiment: object): Promise<boolean> {
    return (embodiment as Device).isConnected();
  }

  async read(_embodiment: object, characteristic: object): Promise<Uint8Array> {
    const value = (await (characteristic as Characteristic).read()).value;
    if (typeof value !== "string") throw new Error("nearby_hardware_empty_value");
    return base64ToBytes(value);
  }

  monitor(
    _embodiment: object,
    characteristic: object,
    listener: (value: Uint8Array) => void,
  ): () => void {
    const subscription = (characteristic as Characteristic).monitor((error, update) => {
      if (error || typeof update?.value !== "string") return;
      try {
        listener(base64ToBytes(update.value));
      } catch {
        // A malformed native value is dropped without leaking its embodiment context.
      }
    });
    return () => subscription.remove();
  }

  async disconnect(embodiment: object): Promise<void> {
    await (embodiment as Device).cancelConnection();
  }

  subscribeSessionLoss(
    embodiment: object,
    listener: (reason: NearbyHardwareSessionLossReason) => void,
  ): () => void {
    let closed = false;
    const notify = (reason: NearbyHardwareSessionLossReason) => {
      if (closed) return;
      closed = true;
      listener(reason);
    };
    const disconnectSubscription = (embodiment as Device).onDisconnected(() =>
      notify("disconnected"),
    );
    const stateSubscription = this.manager.onStateChange((state) => {
      if (state === "Unauthorized") notify("permission-revoked");
      else if (state === "PoweredOff" || state === "Unsupported") {
        notify("bluetooth-unavailable");
      }
    }, true);
    return () => {
      closed = true;
      disconnectSubscription.remove();
      stateSubscription.remove();
    };
  }

  private clearInspection(): void {
    this.inspectedEmbodimentId = null;
    this.inspected.clear();
  }
}

let nearbyHardwareLifecycleInstalled = false;

function ensureNearbyHardwareController() {
  const existing = getConfiguredNearbyHardwareController();
  if (existing) return existing;
  if (!isMobileRuntime()) return null;
  const appState = nativeAppState();
  if (!appState) return null;
  let controller;
  try {
    controller = configureNearbyHardwareController(new ReactNativeBleReadAdapter(), {
      secureRandomBytes: nativeSecureRandomBytes,
    });
  } catch {
    return null;
  }
  if (!controller) return null;
  controller.setForeground(appState.currentState === "active");
  if (!nearbyHardwareLifecycleInstalled) {
    nearbyHardwareLifecycleInstalled = true;
    appState.addEventListener("change", (state) => {
      getConfiguredNearbyHardwareController()?.setForeground(state === "active");
    });
  }
  return controller;
}

/** Process-wide controller shared by Settings, the local chooser, and the Robot Host provider. */
export function getNearbyHardwareController() {
  return ensureNearbyHardwareController();
}

async function ensureNearbyBluetoothPermission(): Promise<void> {
  if (Platform.OS !== "android") return;
  const nativePermissions = nativePermissionsAndroid();
  if (!nativePermissions) throw new Error("nearby_hardware_permission_required");
  const permissions = [
    nativePermissions.PERMISSIONS.BLUETOOTH_SCAN,
    nativePermissions.PERMISSIONS.BLUETOOTH_CONNECT,
  ];
  const results = await nativePermissions.requestMultiple(permissions);
  if (permissions.some((permission) => results[permission] !== nativePermissions.RESULTS.GRANTED)) {
    throw new Error("nearby_hardware_permission_required");
  }
}

async function enumerateBleCharacteristics(embodiment: Device): Promise<
  Array<{
    serviceUuid: string;
    characteristicUuid: string;
    characteristic: Characteristic;
  }>
> {
  const result: Array<{
    serviceUuid: string;
    characteristicUuid: string;
    characteristic: Characteristic;
  }> = [];
  for (const service of await embodiment.services()) {
    for (const characteristic of await service.characteristics()) {
      result.push({
        serviceUuid: service.uuid,
        characteristicUuid: characteristic.uuid,
        characteristic,
      });
    }
  }
  return result;
}

function isReadable(characteristic: Characteristic): boolean {
  return characteristic.isReadable === true;
}

function isNotifiable(characteristic: Characteristic): boolean {
  return characteristic.isNotifiable === true || characteristic.isIndicatable === true;
}

function isMobileRuntime(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}

function requireActiveMobileApp(): void {
  if (nativeAppState()?.currentState !== "active") {
    throw new Error("nearby_hardware_not_foreground");
  }
}

function nativeAppState(): NativeAppStateRuntime | null {
  try {
    const native = require("react-native") as { AppState?: NativeAppStateRuntime };
    return native.AppState && typeof native.AppState.addEventListener === "function"
      ? native.AppState
      : null;
  } catch {
    return null;
  }
}

function nativePermissionsAndroid(): NativePermissionsAndroidRuntime | null {
  try {
    const native = require("react-native") as {
      PermissionsAndroid?: NativePermissionsAndroidRuntime;
    };
    return native.PermissionsAndroid ?? null;
  } catch {
    return null;
  }
}

function nativeSecureRandomBytes(length: number): Uint8Array {
  // Keep the native module lazy: provider-list/status tests and unsupported builds do not need to
  // evaluate Expo Crypto. The callback runs only when a foreground selection mints capabilities.
  const nativeCrypto = require("expo-crypto") as {
    getRandomBytes(byteCount: number): Uint8Array;
  };
  return nativeCrypto.getRandomBytes(length);
}

function base64ToBytes(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)) {
    throw new Error("nearby_hardware_value_invalid");
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const bytes = new Uint8Array((value.length / 4) * 3 - padding);
  let offset = 0;
  for (let index = 0; index < value.length; index += 4) {
    const a = alphabet.indexOf(value[index]!);
    const b = alphabet.indexOf(value[index + 1]!);
    const c = value[index + 2] === "=" ? 0 : alphabet.indexOf(value[index + 2]!);
    const d = value[index + 3] === "=" ? 0 : alphabet.indexOf(value[index + 3]!);
    const combined = (a << 18) | (b << 12) | (c << 6) | d;
    if (offset < bytes.length) bytes[offset++] = (combined >>> 16) & 0xff;
    if (offset < bytes.length) bytes[offset++] = (combined >>> 8) & 0xff;
    if (offset < bytes.length) bytes[offset++] = combined & 0xff;
  }
  return bytes;
}

const MAX_NOTIFICATIONS = 100;
const MAX_NOTIFICATION_ID = 1024;
const MAX_ACTION_ID = 32;
const MAX_REPLY = 4000;
const MAX_TEXT = 4096;
const WHATSAPP_PACKAGES = ["com.whatsapp", "com.whatsapp.w4b"] as const;

/** Android's user-approved cross-app notification bridge. iOS intentionally registers no provider. */
export class AndroidNotificationCenterShim implements EdgeIntegrationProvider {
  readonly id = "notification-center";
  readonly shim = "notifications/android-listener";
  readonly events = ["posted", "removed", "ranking-changed"] as const;

  async available(): Promise<boolean> {
    if (Platform.OS !== "android") return false;
    const module = getNativeModule();
    if (!module) return false;
    try {
      return normalizeStatus(await module.notificationStatus()).platformSupported;
    } catch {
      return false;
    }
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    const module = getNativeModule();
    if (!module || Platform.OS !== "android") {
      throw new Error("notification_center_native_module_unavailable");
    }
    switch (operation) {
      case "status":
        return normalizeStatus(await module.notificationStatus());
      case "list": {
        const limit = boundedInteger(args.limit, 25, 1, MAX_NOTIFICATIONS);
        const native = await module.listNotifications(limit);
        return native
          .map(normalizeNotification)
          .filter((value): value is EdgeNotification => value !== null)
          .sort((a, b) => b.postedAt - a.postedAt || a.id.localeCompare(b.id))
          .slice(0, limit);
      }
      case "open":
        return module.openNotification(
          boundedString(args.notificationId, "notification_id", MAX_NOTIFICATION_ID),
        );
      case "reply":
        return module.replyToNotification(
          boundedString(args.notificationId, "notification_id", MAX_NOTIFICATION_ID),
          boundedString(args.actionId, "notification_action_id", MAX_ACTION_ID),
          boundedString(args.text, "notification_reply", MAX_REPLY),
        );
      case "dismiss":
        return module.dismissNotification(
          boundedString(args.notificationId, "notification_id", MAX_NOTIFICATION_ID),
        );
      // These calls must originate in the foreground Settings UI. Host-core also rejects operations
      // marked userInitiated, but the provider remains safe if reused by a different transport.
      case "authorize":
      case "disconnect":
        throw new Error("user_initiated_operation_required");
      default:
        throw new Error(`unsupported_notification_center_operation:${operation}`);
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    const module = getNativeModule();
    if (Platform.OS !== "android" || !module?.addListener) return () => {};
    const subscriptions = [
      module.addListener("onNotificationPosted", (value) => {
        const raw = record(value);
        const notification = normalizeNotification(raw.notification);
        if (!notification) return;
        emit({
          event: "posted",
          payload: { notification },
          observedAt: observedAt(raw.observedAt),
          id: `posted:${notification.id}:${notification.postedAt}`,
        });
      }),
      module.addListener("onNotificationRemoved", (value) => {
        const raw = record(value);
        const notification = normalizeNotification(raw.notification);
        if (!notification) return;
        const reason = finiteNumber(raw.reason);
        emit({
          event: "removed",
          payload: {
            notification,
            ...(reason === null ? {} : { reason: Math.trunc(reason) }),
          },
          observedAt: observedAt(raw.observedAt),
          id: `removed:${notification.id}:${observedAt(raw.observedAt)}`,
        });
      }),
      module.addListener("onNotificationRankingChanged", (value) => {
        const raw = record(value);
        const notificationIds = Array.isArray(raw.notificationIds)
          ? raw.notificationIds
              .map((id) => optionalIdentifier(id, MAX_NOTIFICATION_ID))
              .filter((id): id is string => id !== null)
              .slice(0, MAX_NOTIFICATIONS)
          : [];
        emit({
          event: "ranking-changed",
          payload: { notificationIds },
          observedAt: observedAt(raw.observedAt),
        });
      }),
    ];
    return () => subscriptions.forEach((subscription) => subscription.remove());
  }
}

/**
 * WhatsApp consumer messages observed through Android's notification role.
 *
 * This binding deliberately does not expose threads or general send: notifications provide neither.
 */
export class AndroidWhatsAppNotificationShim implements EdgeIntegrationProvider {
  readonly id = "whatsapp-consumer";
  readonly shim = "whatsapp/android-notifications";
  readonly events = ["message-received"] as const;

  async available(): Promise<boolean> {
    if (Platform.OS !== "android") return false;
    const module = getNativeModule();
    if (!module) return false;
    try {
      return normalizeStatus(await module.notificationStatus()).platformSupported;
    } catch {
      return false;
    }
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    const module = getNativeModule();
    if (!module || Platform.OS !== "android") {
      throw new Error("whatsapp_notification_bridge_unavailable");
    }
    switch (operation) {
      case "status": {
        const status = normalizeStatus(await module.notificationStatus());
        return { ...status, packages: [...WHATSAPP_PACKAGES] };
      }
      case "reply":
        return module.replyToNotificationForPackages(
          boundedString(args.notificationId, "notification_id", MAX_NOTIFICATION_ID),
          boundedString(args.actionId, "notification_action_id", MAX_ACTION_ID),
          boundedString(args.text, "notification_reply", MAX_REPLY),
          [...WHATSAPP_PACKAGES],
        );
      default:
        throw new Error(`unsupported_whatsapp_notification_operation:${operation}`);
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    const module = getNativeModule();
    if (Platform.OS !== "android" || !module?.addListener) return () => {};
    const subscription = module.addListener("onNotificationPosted", (value) => {
      const raw = record(value);
      const notification = normalizeNotification(raw.notification);
      if (!notification || !isWhatsAppPackage(notification.packageName)) return;
      emit({
        event: "message-received",
        payload: { notification },
        observedAt: observedAt(raw.observedAt),
        id: `whatsapp:${notification.id}:${notification.postedAt}`,
      });
    });
    return () => subscription.remove();
  }
}

/** Low-sensitivity embodiment/runtime facts available on both mobile targets. */
export class MobileEmbodimentContextShim implements EdgeIntegrationProvider {
  readonly id = "embodiment-context";
  readonly shim = "embodiment-context/react-native";

  async available(): Promise<boolean> {
    return getNativeModule() !== null && (Platform.OS === "android" || Platform.OS === "ios");
  }

  async call(operation: string): Promise<unknown> {
    const module = getNativeModule();
    if (!module) throw new Error("embodiment_context_native_module_unavailable");
    if (operation === "status") return { available: true, platform: Platform.OS };
    if (operation === "snapshot")
      return normalizeEmbodimentContext(await module.embodimentContextSnapshot());
    throw new Error(`unsupported_embodiment_context_operation:${operation}`);
  }
}

export interface MobileEdgeIntegrationOptions {
  realtimeVoice?: MobileHostAudioOptions;
  screenContext?: MobileHostScreenOptions;
  accessibility?: AndroidAccessibilityEdgeOptions;
}

/** Providers compiled into this target. Runtime probes remain authoritative. */
export function makeMobileEdgeIntegrations(
  options: MobileEdgeIntegrationOptions = {},
): EdgeIntegrationProvider[] {
  const providers: EdgeIntegrationProvider[] = [];
  if (Platform.OS === "android") {
    providers.push(new AndroidNotificationCenterShim());
    providers.push(new AndroidWhatsAppNotificationShim());
    providers.push(...makeAndroidMediaSessionEdgeIntegrations());
  }
  providers.push(...makeAndroidAccessibilityEdgeIntegrations(options.accessibility));
  if (Platform.OS === "android" || Platform.OS === "ios") {
    providers.push(new MobileEmbodimentContextShim());
    providers.push(new ExpoEmbodimentLocationShim());
    providers.push(...makeNearbyHardwareEdgeIntegrations(ensureNearbyHardwareController()));
  }
  providers.push(...makeRealtimeVoiceEdgeIntegrations(options.realtimeVoice));
  providers.push(...makeMobileScreenEdgeIntegrations(options.screenContext));
  providers.push(...makeMobileCameraEdgeIntegrations());
  providers.push(...makeMobilePhotoPickerEdgeIntegrations());
  providers.push(...makeMobileFileEdgeIntegrations());
  providers.push(...makeMobilePushNotificationEdgeIntegrations());
  providers.push(...makeMobileShareEdgeIntegrations());
  providers.push(...makeMobileUserNotificationEdgeIntegrations());
  providers.push(...makePhoneTelephonyEdgeIntegrations());
  providers.push(...makeSystemMessagingEdgeIntegrations());
  providers.push(...makePersonalDataEdgeIntegrations());
  return providers;
}

/** Foreground-only connection handoff. The OS settings screen owns the actual authorization. */
export async function authorizeNotificationCenter(): Promise<NotificationCenterStatus | null> {
  if (Platform.OS !== "android") return unsupportedNotificationStatus();
  const module = getNativeModule();
  if (!module) return null;
  await module.setNotificationSharingEnabled(true);
  await module.openNotificationSettings();
  return normalizeStatus(await module.notificationStatus());
}

/** Foreground-only local disconnect. OS authorization can additionally be revoked in Settings. */
export async function disconnectNotificationCenter(): Promise<NotificationCenterStatus | null> {
  if (Platform.OS !== "android") return unsupportedNotificationStatus();
  const module = getNativeModule();
  if (!module) return null;
  return normalizeStatus(await module.setNotificationSharingEnabled(false));
}

export async function notificationCenterStatus(): Promise<NotificationCenterStatus | null> {
  if (Platform.OS !== "android") return unsupportedNotificationStatus();
  const module = getNativeModule();
  if (!module) return null;
  return normalizeStatus(await module.notificationStatus());
}

export function normalizeNotification(value: unknown): EdgeNotification | null {
  const raw = record(value);
  const id = optionalIdentifier(raw.id, MAX_NOTIFICATION_ID);
  const packageName = optionalIdentifier(raw.packageName, 256);
  if (!id || !packageName) return null;
  const postedAt =
    typeof raw.postedAt === "number" && Number.isFinite(raw.postedAt) && raw.postedAt >= 0
      ? raw.postedAt
      : 0;
  const replyActions = Array.isArray(raw.replyActions)
    ? raw.replyActions
        .map(normalizeReplyAction)
        .filter((action): action is NotificationReplyAction => action !== null)
        .sort((a, b) => numericActionId(a.id) - numericActionId(b.id) || a.id.localeCompare(b.id))
        .slice(0, 20)
    : [];
  const normalized: EdgeNotification = {
    id,
    packageName,
    appLabel: optionalBoundedString(raw.appLabel, 256) ?? packageName,
    postedAt,
    isGroupSummary: raw.isGroupSummary === true,
    canOpen: raw.canOpen === true,
    canDismiss: raw.canDismiss === true,
    replyActions,
  };
  for (const key of [
    "title",
    "text",
    "subText",
    "summaryText",
    "conversationTitle",
    "category",
    "groupId",
  ] as const) {
    const text = optionalBoundedString(raw[key], MAX_TEXT);
    if (text) normalized[key] = text;
  }
  return normalized;
}

function normalizeReplyAction(value: unknown): NotificationReplyAction | null {
  const raw = record(value);
  const id = optionalIdentifier(raw.id, MAX_ACTION_ID);
  if (!id) return null;
  const choices = Array.isArray(raw.choices)
    ? [...new Set(raw.choices.map((choice) => optionalBoundedString(choice, 256)).filter(Boolean))]
        .sort()
        .slice(0, 20)
    : [];
  return {
    id,
    title: optionalBoundedString(raw.title, 256) ?? "Reply",
    allowsFreeForm: raw.allowsFreeForm === true,
    choices: choices as string[],
  };
}

function normalizeStatus(value: unknown): NotificationCenterStatus {
  const raw = record(value);
  const supported = raw.platformSupported === true;
  return {
    provider:
      raw.provider === "android-notification-listener"
        ? "android-notification-listener"
        : "ios-unavailable",
    platformSupported: supported,
    sharingEnabled: supported && raw.sharingEnabled === true,
    permissionGranted: supported && raw.permissionGranted === true,
    serviceConnected: supported && raw.serviceConnected === true,
    ...(typeof raw.note === "string" ? { note: raw.note.slice(0, 512) } : {}),
  };
}

function unsupportedNotificationStatus(): NotificationCenterStatus {
  return {
    provider: "ios-unavailable",
    platformSupported: false,
    sharingEnabled: false,
    permissionGranted: false,
    serviceConnected: false,
    note: "iOS does not expose other apps' notifications to third-party applications.",
  };
}

function normalizeEmbodimentContext(value: unknown): EmbodimentContextSnapshot {
  const raw = record(value);
  const platform = raw.platform === "android" ? "android" : "ios";
  const snapshot: EmbodimentContextSnapshot = {
    platform,
    osVersion: optionalBoundedString(raw.osVersion, 128) ?? "unknown",
    model: optionalBoundedString(raw.model, 256) ?? "unknown",
    locale: optionalBoundedString(raw.locale, 128) ?? "und",
    timeZone: optionalBoundedString(raw.timeZone, 128) ?? "UTC",
    powerSaveMode: raw.powerSaveMode === true,
  };
  const manufacturer = optionalBoundedString(raw.manufacturer, 256);
  if (manufacturer) snapshot.manufacturer = manufacturer;
  for (const key of ["apiLevel", "thermalState", "batteryState"] as const) {
    const number = finiteNumber(raw[key]);
    if (number !== null) snapshot[key] = Math.trunc(number);
  }
  const batteryLevel = finiteNumber(raw.batteryLevel);
  if (batteryLevel !== null) snapshot.batteryLevel = Math.max(0, Math.min(1, batteryLevel));
  else if (raw.batteryLevel === null) snapshot.batteryLevel = null;
  if (typeof raw.notificationsEnabled === "boolean") {
    snapshot.notificationsEnabled = raw.notificationsEnabled;
  }
  return snapshot;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function boundedInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.trunc(value)));
}

function boundedString(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || value.length < 1 || value.length > maxLength) {
    throw new Error(`${name}_invalid`);
  }
  return value;
}

function optionalBoundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, maxLength) : null;
}

function optionalIdentifier(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim();
  return cleaned && cleaned.length <= maxLength ? cleaned : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function numericActionId(id: string): number {
  const parsed = Number(id);
  return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}

function isWhatsAppPackage(packageName: string): boolean {
  return (WHATSAPP_PACKAGES as readonly string[]).includes(packageName);
}

function observedAt(value: unknown): number {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed >= 0 ? parsed : Date.now();
}
