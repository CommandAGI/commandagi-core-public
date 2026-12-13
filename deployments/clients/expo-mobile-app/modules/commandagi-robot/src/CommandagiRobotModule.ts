import { requireOptionalNativeModule } from "expo";

/** One USB serial port of an attached board: "<device name>#<port index>" (a composite board has several). */
export interface NativeSerialPortInfo {
  port: string;
  vendorId: number;
  productId: number;
  index: number;
  permitted: boolean;
  /** The board's USB product and serial strings; Android gives them only after permission. */
  product?: string | null;
  serial?: string | null;
}

/**
 * The typed surface of the native `CommandagiRobot` module (Kotlin / Swift): the phone's USB serial ports as bytes.
 *
 * The native side knows no servo protocol and decides nothing. The servo-bus session that frames, clamps, checks the
 * coupled limits and records every goal before it is sent is the shared JavaScript driver
 * (packages/runtime/adapters/drivers/servo-bus.js, reached through ./nativeSerial.ts). So a robot type is data (a
 * definition's channel), and no rule has a second copy in native code.
 *
 * `requireOptionalNativeModule` returns `null` when the module isn't linked (iOS, Expo Go, web, jest-expo/node) so the
 * JS glue degrades to "no robot attached" and stays testable with a fake at the byte edge.
 */
export interface CommandagiRobotNativeModule {
  /** Is a compatible USB serial board physically present, regardless of permission state? */
  isSerialPresent(): Promise<boolean>;
  /** Is a compatible board attached AND has the person granted USB permission for it? */
  isSerialAttached(): Promise<boolean>;
  /** Every port of every compatible board. */
  listPorts(): Promise<NativeSerialPortInfo[]>;
  /** Ask the person for USB permission (the system dialog) for a port's board, or the first board. Returns granted. */
  requestSerialPermission(port?: string | null): Promise<boolean>;
  /** Open a port at `baud` (8N1). False when it cannot be opened (not present, not permitted, already open). */
  openPort(port: string, baud: number): Promise<boolean>;
  /** Write bytes (base64) once. Rejects when the port is not open or the write fails; nothing is retried. */
  writePort(port: string, data: string): Promise<void>;
  /** Close a port; an `onSerialClose` follows. */
  closePort(port: string): Promise<void>;
  /** `onSerialData` { port, data: base64 } for every chunk that arrives; `onSerialClose` { port, reason } once. */
  addListener(
    event: "onSerialData" | "onSerialClose",
    listener: (event: { port: string; data?: string; reason?: string }) => void,
  ): { remove(): void };
}

let nativeModule: CommandagiRobotNativeModule | null =
  requireOptionalNativeModule<CommandagiRobotNativeModule>("CommandagiRobot");

/** Test-only seam: inject a fake native module (or null to simulate an unlinked module). */
export function __setNativeModuleForTests(mod: CommandagiRobotNativeModule | null): void {
  nativeModule = mod;
}

/** The native module if linked on this platform, else null. */
export function getNativeModule(): CommandagiRobotNativeModule | null {
  return nativeModule;
}
