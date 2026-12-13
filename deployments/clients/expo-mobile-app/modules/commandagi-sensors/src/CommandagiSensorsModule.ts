import { requireOptionalNativeModule } from "expo";

/**
 * The typed surface of the native `CommandagiSensors` module (Swift / Kotlin).
 *
 * `requireOptionalNativeModule` returns `null` when the native module isn't linked (Expo Go, web,
 * jest-expo/node) instead of throwing — so the JS glue can degrade to "unsupported" gracefully and
 * stay unit-testable. Tests inject a mock via {@link __setNativeModuleForTests}.
 */
export interface CommandagiSensorsNativeModule {
  /** LiDAR / depth — ARKit sceneDepth (iOS) / ARCore Depth (Android, where supported). */
  isLidarSupported(): Promise<boolean>;
  startDepth(): Promise<void>;
  stopDepth(): Promise<void>;
  /** Latest depth frame as a base64 `cagipcd1` blob, or null if none ready / unsupported. */
  pullPointCloud(): Promise<string | null>;

  /** Force / tactile — BLE seam. True only when a configured peripheral is connected with data. */
  isForceAvailable(): Promise<boolean>;
  /** Latest force frame as a `force-v1` JSON string, or null when no peripheral is connected. */
  pullForce(): Promise<string | null>;

  /** Screen capture (Android MediaProjection / iOS ReplayKit). Platform-supported regardless of
   *  hardware; `isScreenCaptureSupported()` is the static capability, `startScreenCapture()` triggers
   *  the OS consent prompt and returns whether the user granted it. */
  isScreenCaptureSupported(): Promise<boolean>;
  /** Begin screen capture (prompts for consent the first time). Resolves true once frames are flowing. */
  startScreenCapture(): Promise<boolean>;
  stopScreenCapture(): Promise<void>;
  /** Latest screen frame as a base64 JPEG (no data: prefix), or null if none ready / not started. */
  pullScreenFrame(): Promise<string | null>;

  /** App Store **storefront** country (the authoritative jurisdiction for Apple's payment rules):
   *  StoreKit `Storefront.current.countryCode` (ISO-3166 alpha-3, e.g. "USA") on iOS; null on Android
   *  / when unsupported. Used to apply Apple's external-payment *allowances* precisely (US/EU/KR). */
  storefrontCountry(): Promise<string | null>;
}

let nativeModule: CommandagiSensorsNativeModule | null =
  requireOptionalNativeModule<CommandagiSensorsNativeModule>("CommandagiSensors");

/** Test-only seam: inject a fake native module (or null to simulate an unlinked module). */
export function __setNativeModuleForTests(mod: CommandagiSensorsNativeModule | null): void {
  nativeModule = mod;
}

/** The native module if linked on this platform, else null. */
export function getNativeModule(): CommandagiSensorsNativeModule | null {
  return nativeModule;
}
