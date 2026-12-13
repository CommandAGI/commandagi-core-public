import { requireOptionalNativeModule } from "expo";

/**
 * The typed surface of the native `CommandagiHid` module (Kotlin / Swift).
 *
 * The native side is a dumb transport, exactly as `CommandagiRobot`'s is: it owns the Bluetooth HID
 * profile and emits input reports. All intent-level knowledge — what a double-click is, how a chord
 * lowers to keycodes, when a drag holds a button — lives in TypeScript on top of the platform-wide
 * `HidControl` vocabulary, so a second relay provider cannot quietly disagree with this one.
 *
 * `requireOptionalNativeModule` returns `null` when the module isn't linked (iOS ships a stub that
 * answers `isSupported() === false`, plus Expo Go, web and jest-expo/node), so the JS glue degrades to
 * "this device cannot be a relay" and stays unit-testable.
 */
export interface CommandagiHidNativeModule {
  /** Can this device act as a HID peripheral at all? Cheap, never prompts. */
  isSupported(): boolean;
  /** Has a host connected, i.e. will reports actually land somewhere? */
  isConnected(): boolean;
  /** The connected host's name, when it can be read. */
  connectedHostName(): string | null;
  /** Register the HID descriptor and start advertising. Resolves on REGISTRATION, not on connection. */
  register(): Promise<boolean>;
  /** Stop being a pointer and drop the host. */
  unregister(): Promise<boolean>;
  /** Absolute pointer position, normalised 0..1. `tipDown` presses as it moves. */
  moveTo(x: number, y: number, tipDown: boolean): Promise<boolean>;
  /** Relative pointer motion in HID mouse units. */
  move(dx: number, dy: number): Promise<boolean>;
  /** Press and HOLD a button (0 left, 1 right, 2 middle) — held until `buttonUp`, so drags work. */
  buttonDown(button: number): Promise<boolean>;
  buttonUp(button: number): Promise<boolean>;
  /** Wheel detents; positive scrolls down. */
  scroll(wheel: number): Promise<boolean>;
  /** Modifier bitmask + up to six USB keycodes, followed by an automatic all-zero release report. */
  key(modifiers: number, keycodes: number[]): Promise<boolean>;
}

let nativeModule: CommandagiHidNativeModule | null =
  requireOptionalNativeModule<CommandagiHidNativeModule>("CommandagiHid");

/** Test-only seam: inject a fake native module (or null to simulate an unlinked one). */
export function __setNativeModuleForTests(mod: CommandagiHidNativeModule | null): void {
  nativeModule = mod;
}

/** The native module if linked AND usable on this platform, else null. */
export function getNativeModule(): CommandagiHidNativeModule | null {
  return nativeModule;
}
