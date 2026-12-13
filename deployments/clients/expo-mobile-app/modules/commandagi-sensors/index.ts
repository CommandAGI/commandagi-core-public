/**
 * `commandagi-sensors` — local Expo native module bridging real embodiment sensors to JS for CommandAGI
 * worker mode.
 *
 * Native side (uncompiled in this repo; needs Xcode / Gradle):
 *  - iOS (Swift): ARKit `.sceneDepth` LiDAR → `cagipcd1` point cloud; CoreBluetooth force seam.
 *  - Android (Kotlin): ARCore Depth capability check + BLE force seam (depth capture pending a render
 *    loop — reports unsupported, never faked).
 *
 * This TS layer is the typed, cross-platform contract. It is fully unit-tested against a mocked native
 * module and plugs into `@commandagi/host-core`'s `PointCloudSource` / `ForceSource` seams via
 * {@link NativeLidarBackend} and {@link PhoneForceSource}.
 */
import type { ForceSample, ForceSource, ForceReading } from "@commandagi/host-core";
import type { LidarBackend } from "../../src/phoneLidar";
import type { ScreenBackend } from "../../src/phoneScreen";
import { getNativeModule } from "./src/CommandagiSensorsModule";

export {
  __setNativeModuleForTests,
  getNativeModule,
  type CommandagiSensorsNativeModule,
} from "./src/CommandagiSensorsModule";

// ── Typed convenience wrapper ──────────────────────────────────────────────

/** Is a depth/LiDAR sensor present + permitted on this embodiment? (False if the module isn't linked.) */
export async function isLidarSupported(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  try {
    return await mod.isLidarSupported();
  } catch {
    return false;
  }
}

/** Begin the ARKit/ARCore depth session (no-op if unsupported/unlinked). */
export async function startDepth(): Promise<void> {
  const mod = getNativeModule();
  if (!mod) return;
  try {
    await mod.startDepth();
  } catch {
    /* ignore */
  }
}

/** Stop the depth session (no-op if unsupported/unlinked). */
export async function stopDepth(): Promise<void> {
  const mod = getNativeModule();
  if (!mod) return;
  try {
    await mod.stopDepth();
  } catch {
    /* ignore */
  }
}

/** Pull the latest point cloud as base64 `cagipcd1`, or null. */
export async function pullPointCloud(): Promise<string | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  try {
    return await mod.pullPointCloud();
  } catch {
    return null;
  }
}

/** Is a configured force/tactile peripheral connected + delivering data? */
export async function isForceAvailable(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  try {
    return await mod.isForceAvailable();
  } catch {
    return false;
  }
}

/** Pull the latest force frame as a `force-v1` JSON string, or null. */
export async function pullForce(): Promise<string | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  try {
    return await mod.pullForce();
  } catch {
    return null;
  }
}

// ── Screen capture (MediaProjection / ReplayKit) ────────────────────────────

/** Can this OS capture the screen at all? (False if the module isn't linked.) */
export async function isScreenCaptureSupported(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  try {
    return await mod.isScreenCaptureSupported();
  } catch {
    return false;
  }
}

/** Start screen capture (prompts for OS consent the first time). Returns whether it's now running. */
export async function startScreenCapture(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  try {
    return await mod.startScreenCapture();
  } catch {
    return false;
  }
}

/** Stop screen capture (no-op if not running / unlinked). */
export async function stopScreenCapture(): Promise<void> {
  const mod = getNativeModule();
  if (!mod) return;
  try {
    await mod.stopScreenCapture();
  } catch {
    /* ignore */
  }
}

/** Pull the latest screen frame as a base64 JPEG (no `data:` prefix), or null. */
export async function pullScreenFrame(): Promise<string | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  try {
    return await mod.pullScreenFrame();
  } catch {
    return null;
  }
}

/**
 * The App Store **storefront** country (ISO-3166 alpha-3 on iOS, e.g. "USA") — the authoritative
 * jurisdiction for Apple's payment rules. Null on Android, in Expo Go, or when the module isn't
 * linked (callers fall back to the embodiment locale region). Never throws.
 */
export async function getStorefrontCountry(): Promise<string | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  try {
    const c = await mod.storefrontCountry();
    return c && /^[A-Za-z]{2,3}$/.test(c) ? c.toUpperCase() : null;
  } catch {
    return null;
  }
}

// ── host-core seams ────────────────────────────────────────────────────────

/**
 * A {@link LidarBackend} (the seam in `src/phoneLidar.ts`) backed by the native module. Drives the
 * depth session lazily on first `isSupported()` and hands `PhoneLidarSource` `cagipcd1` frames so it
 * lights up with zero changes to host-core.
 */
export class NativeLidarBackend implements LidarBackend {
  private started = false;

  async isSupported(): Promise<boolean> {
    const ok = await isLidarSupported();
    if (ok && !this.started) {
      this.started = true;
      await startDepth();
    }
    return ok;
  }

  async pullPointCloud(): Promise<{ base64: string; format: string } | null> {
    const base64 = await pullPointCloud();
    if (!base64) return null;
    return { base64, format: "cagipcd1" };
  }

  /** Remote on/off: start or stop the depth session without tearing the backend down. */
  async setEnabled(on: boolean): Promise<void> {
    if (on && !this.started) {
      this.started = true;
      await startDepth();
    } else if (!on && this.started) {
      this.started = false;
      await stopDepth();
    }
  }

  /** Stop the underlying depth session. */
  async dispose(): Promise<void> {
    if (this.started) {
      this.started = false;
      await stopDepth();
    }
  }
}

/** A native lidar backend instance, or undefined to keep the always-unavailable stub. */
export function makeNativeLidarBackend(): LidarBackend | undefined {
  // Only return a backend when the native module is actually linked; otherwise the stub is correct.
  return getNativeModule() ? new NativeLidarBackend() : undefined;
}

/** A {@link ScreenBackend} (the seam in `src/phoneScreen.ts`) backed by the native module. */
export class NativeScreenBackend implements ScreenBackend {
  async isSupported(): Promise<boolean> {
    return isScreenCaptureSupported();
  }
  async start(): Promise<boolean> {
    return startScreenCapture();
  }
  async stop(): Promise<void> {
    return stopScreenCapture();
  }
  async pullFrame(): Promise<string | null> {
    return pullScreenFrame();
  }
}

/** A native screen-capture backend instance, or undefined to keep the always-unavailable stub. */
export function makeNativeScreenBackend(): ScreenBackend | undefined {
  return getNativeModule() ? new NativeScreenBackend() : undefined;
}

/** One reading is valid iff it has a string `id`; pos/f are length-3 number tuples when present. */
function parseReading(raw: unknown): ForceReading | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string") return null;
  const out: ForceReading = { id: r.id };
  if (isVec3(r.pos)) out.pos = r.pos;
  if (isVec3(r.f)) out.f = r.f;
  if (typeof r.n === "number") out.n = r.n;
  if (typeof r.unit === "string") out.unit = r.unit;
  return out;
}

function isVec3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((x) => typeof x === "number" && Number.isFinite(x))
  );
}

/** Parse a `force-v1` JSON string into a {@link ForceSample}, or null if malformed/empty. */
export function parseForceV1(json: string): ForceSample | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.readings)) return null;
  const readings = obj.readings.map(parseReading).filter((r): r is ForceReading => r !== null);
  if (readings.length === 0) return null;
  const sample: ForceSample = { readings };
  if (typeof obj.t === "number") sample.t = obj.t;
  if (typeof obj.frame === "string") sample.frame = obj.frame;
  return sample;
}

/**
 * A host-core {@link ForceSource} over the native BLE force seam. `available()` is true only when the
 * native module reports a connected peripheral; `pull()` decodes the `force-v1` JSON into readings.
 */
export class PhoneForceSource implements ForceSource {
  async available(): Promise<boolean> {
    return isForceAvailable();
  }

  async pull(): Promise<ForceSample | null> {
    const json = await pullForce();
    if (!json) return null;
    return parseForceV1(json);
  }
}
