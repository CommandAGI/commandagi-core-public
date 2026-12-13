import { requireOptionalNativeModule } from "expo";

export type HealthProviderId = "apple-health" | "health-connect";

export interface HealthStatus {
  provider: HealthProviderId;
  available: boolean;
  sharingEnabled: boolean;
  granted: string[];
  note?: string;
}

export interface HealthSummary {
  from: number;
  to: number;
  steps?: number;
  activeEnergyKcal?: number;
  heartRate?: { averageBpm: number; samples?: number };
  sleep?: { minutes: number; sessions: number };
  workouts?: { minutes: number; sessions: number };
}

export interface CommandagiHealthNativeModule {
  providerId(): Promise<HealthProviderId | null>;
  isAvailable(integration: string): Promise<boolean>;
  status(integration: string): Promise<HealthStatus>;
  authorize(integration: string, dataTypes: string[]): Promise<HealthStatus>;
  disconnect(integration: string): Promise<HealthStatus>;
  summary(integration: string, fromMs: number, toMs: number): Promise<HealthSummary>;
}

let nativeModule: CommandagiHealthNativeModule | null =
  requireOptionalNativeModule<CommandagiHealthNativeModule>("CommandagiHealth");

export function __setNativeModuleForTests(module: CommandagiHealthNativeModule | null): void {
  nativeModule = module;
}

export function getNativeModule(): CommandagiHealthNativeModule | null {
  return nativeModule;
}
