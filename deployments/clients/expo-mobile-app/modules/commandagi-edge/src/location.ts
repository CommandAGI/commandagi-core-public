import * as Location from "expo-location";
import * as SecureStore from "expo-secure-store";
import type { EdgeIntegrationProvider } from "@commandagi/host-core";
import { Platform } from "react-native";

const LOCATION_ENABLED_KEY = "edge.embodiment-location.enabled";

export interface EmbodimentLocationStatus {
  platformSupported: boolean;
  sharingEnabled: boolean;
  permissionStatus: "granted" | "denied" | "undetermined";
  canAskAgain: boolean;
}

export interface EmbodimentLocationSnapshot {
  timestamp: number;
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  altitudeMeters?: number;
  altitudeAccuracyMeters?: number;
  headingDegrees?: number;
  speedMetersPerSecond?: number;
}

export class ExpoEmbodimentLocationShim implements EdgeIntegrationProvider {
  readonly id = "embodiment-location";
  readonly shim = "embodiment-location/expo";

  async available(): Promise<boolean> {
    return Platform.OS === "android" || Platform.OS === "ios";
  }

  async call(operation: string): Promise<unknown> {
    switch (operation) {
      case "status":
        return embodimentLocationStatus();
      case "current":
        return currentEmbodimentLocation();
      case "authorize":
      case "disconnect":
        throw new Error("user_initiated_operation_required");
      default:
        throw new Error(`unsupported_embodiment_location_operation:${operation}`);
    }
  }
}

/** Foreground-only permission request, called directly from the native Settings screen. */
export async function authorizeEmbodimentLocation(): Promise<EmbodimentLocationStatus> {
  if (!mobilePlatform()) return unsupportedStatus();
  const response = await Location.requestForegroundPermissionsAsync();
  if (response.status === Location.PermissionStatus.GRANTED) {
    await SecureStore.setItemAsync(LOCATION_ENABLED_KEY, "1");
  }
  return normalizePermission(response, response.status === Location.PermissionStatus.GRANTED);
}

/** Stop CommandAGI sharing without altering location permission used by other app features. */
export async function disconnectEmbodimentLocation(): Promise<EmbodimentLocationStatus> {
  await SecureStore.deleteItemAsync(LOCATION_ENABLED_KEY);
  return embodimentLocationStatus();
}

export async function embodimentLocationStatus(): Promise<EmbodimentLocationStatus> {
  if (!mobilePlatform()) return unsupportedStatus();
  const [permission, enabled] = await Promise.all([
    Location.getForegroundPermissionsAsync(),
    SecureStore.getItemAsync(LOCATION_ENABLED_KEY),
  ]);
  return normalizePermission(permission, enabled === "1");
}

export async function currentEmbodimentLocation(): Promise<EmbodimentLocationSnapshot> {
  const status = await embodimentLocationStatus();
  if (!status.sharingEnabled) throw new Error("embodiment_location_not_connected");
  const position = await Location.getCurrentPositionAsync({
    accuracy: Location.Accuracy.Balanced,
  });
  const result: EmbodimentLocationSnapshot = {
    timestamp: finite(position.timestamp, Date.now()),
    latitude: clamp(finite(position.coords.latitude, 0), -90, 90),
    longitude: clamp(finite(position.coords.longitude, 0), -180, 180),
  };
  optionalFinite(result, "accuracyMeters", position.coords.accuracy, 0);
  optionalFinite(result, "altitudeMeters", position.coords.altitude);
  optionalFinite(result, "altitudeAccuracyMeters", position.coords.altitudeAccuracy, 0);
  optionalFinite(result, "headingDegrees", position.coords.heading, 0, 360);
  optionalFinite(result, "speedMetersPerSecond", position.coords.speed, 0);
  return result;
}

function normalizePermission(
  permission: Location.LocationPermissionResponse,
  locallyEnabled: boolean,
): EmbodimentLocationStatus {
  const granted = permission.status === Location.PermissionStatus.GRANTED;
  return {
    platformSupported: true,
    sharingEnabled: granted && locallyEnabled,
    permissionStatus:
      permission.status === Location.PermissionStatus.GRANTED
        ? "granted"
        : permission.status === Location.PermissionStatus.DENIED
          ? "denied"
          : "undetermined",
    canAskAgain: permission.canAskAgain === true,
  };
}

function unsupportedStatus(): EmbodimentLocationStatus {
  return {
    platformSupported: false,
    sharingEnabled: false,
    permissionStatus: "denied",
    canAskAgain: false,
  };
}

function mobilePlatform(): boolean {
  return Platform.OS === "android" || Platform.OS === "ios";
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function optionalFinite<K extends keyof EmbodimentLocationSnapshot>(
  target: EmbodimentLocationSnapshot,
  key: K,
  value: unknown,
  minimum?: number,
  maximum?: number,
): void {
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  let normalized = value;
  if (minimum !== undefined) normalized = Math.max(minimum, normalized);
  if (maximum !== undefined) normalized = Math.min(maximum, normalized);
  target[key] = normalized as EmbodimentLocationSnapshot[K];
}
