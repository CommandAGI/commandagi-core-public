/**
 * React Native compile-target shims for the edge integration plane.
 *
 * The native module selects the authoritative platform provider (HealthKit or Health Connect); the
 * host transport sees only an `EdgeIntegrationProvider`. Authorization is invoked directly by the
 * foreground Settings UI, never through the remote host call path.
 */
import { Platform } from "react-native";
import type { EdgeIntegrationProvider } from "@commandagi/host-core";
import {
  getNativeModule,
  type HealthProviderId,
  type HealthStatus,
  type HealthSummary,
} from "./src/CommandagiHealthModule";

export {
  __setNativeModuleForTests,
  getNativeModule,
  type CommandagiHealthNativeModule,
  type HealthProviderId,
  type HealthStatus,
  type HealthSummary,
} from "./src/CommandagiHealthModule";

export const WELLNESS_DATA_TYPES = [
  "steps",
  "activeEnergy",
  "heartRate",
  "sleep",
  "workouts",
] as const;

export function healthProviderForPlatform(): HealthProviderId | null {
  if (Platform.OS === "ios") return "apple-health";
  if (Platform.OS === "android") return "health-connect";
  return null;
}

export class ReactNativeHealthShim implements EdgeIntegrationProvider {
  readonly shim: string;

  constructor(readonly id: HealthProviderId) {
    this.shim = `${id}/react-native`;
  }

  async available(): Promise<boolean> {
    const module = getNativeModule();
    if (!module || (await module.providerId()) !== this.id) return false;
    return module.isAvailable(this.id);
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    const module = getNativeModule();
    if (!module) throw new Error("health_native_module_unavailable");
    if (operation === "status") return module.status(this.id);
    if (operation === "summary") {
      const now = Date.now();
      const to = finiteTime(args.to, now);
      const from = finiteTime(args.from, to - 24 * 60 * 60 * 1000);
      if (from >= to) throw new Error("health_summary_invalid_range");
      // Keep one edge call bounded even if a model asks for an unbounded history.
      const boundedFrom = Math.max(from, to - 30 * 24 * 60 * 60 * 1000);
      return module.summary(this.id, boundedFrom, to);
    }
    if (operation === "authorize") {
      return module.authorize(this.id, [...WELLNESS_DATA_TYPES]);
    }
    if (operation === "disconnect") return module.disconnect(this.id);
    throw new Error(`unsupported_health_operation:${operation}`);
  }
}

function finiteTime(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Shims compiled into the React Native target. Only the current platform's provider is registered. */
export function makeHealthEdgeIntegrations(): EdgeIntegrationProvider[] {
  const provider = healthProviderForPlatform();
  return provider ? [new ReactNativeHealthShim(provider)] : [];
}

/** Foreground-only connection helper for the native Settings screen. */
export async function authorizeHealth(): Promise<HealthStatus | null> {
  const provider = healthProviderForPlatform();
  const module = getNativeModule();
  if (!provider || !module) return null;
  return module.authorize(provider, [...WELLNESS_DATA_TYPES]);
}

/** Foreground-only local disconnect. Does not alter permissions used by other apps. */
export async function disconnectHealth(): Promise<HealthStatus | null> {
  const provider = healthProviderForPlatform();
  const module = getNativeModule();
  if (!provider || !module) return null;
  return module.disconnect(provider);
}

export async function healthStatus(): Promise<HealthStatus | null> {
  const provider = healthProviderForPlatform();
  const module = getNativeModule();
  if (!provider || !module) return null;
  return module.status(provider);
}
