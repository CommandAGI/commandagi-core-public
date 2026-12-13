/** Types for sim-flight.js (aircraft in a simulation, docs/formats.md § simulation aircraft). */
export type AirState = { wind: [number, number, number]; temperature_k: number; pressure_pa: number };
export type AirSample = AirState & { t_s: number };
export type SceneAir = (AirState | { samples: AirSample[] }) & { source?: string };
export declare const AIRFRAME_KINDS: readonly ['fixed-wing', 'multirotor'];
export declare const AIRCRAFT_FIELDS: readonly string[];
export declare const MAX_INPUTS: number;
export declare function airframeProblems(airframe: unknown): string[];
export declare function airFromEnvironment(environment: { bulkFlowMps?: readonly number[]; dryBulbTemperatureK?: number; absolutePressurePa?: number; provenance?: { source?: string } } | null | undefined): SceneAir | null;
export declare function airFromWeatherFrames(frames: readonly unknown[], options: { from: string; until?: string | null; entity?: string }): { samples: AirSample[]; source: string };
export declare function windToward(speed: number, fromDeg: number): [number, number, number];
export declare function airProblems(air: unknown): string[];
export declare function aircraftEntryProblems(entry: unknown): string[];
