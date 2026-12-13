/** Types for factory.js: the machine contract and the twin level (docs/factories.md). */
export declare const MACHINE_LEVELS: readonly string[];
export declare const BASES: readonly string[];
export declare const TWIN_LEVELS: readonly string[];
export declare function paramsProblems(params: unknown): string[];
export declare function unitInputProblems(inputs: unknown, params?: Record<string, unknown>, where?: string): string[];
export declare function unitValues(params?: Record<string, { default: unknown }>, inputs?: Record<string, unknown>): Record<string, unknown>;
export declare function machineProblems(t: unknown): string[];
export declare function basisOf(t: unknown, path: string): string;
export declare function twinLevel(o: { definition: unknown; unit?: Record<string, unknown>; calibrated?: boolean }): { level: string; why: string[] };
export declare function facilityTwinLevel(levels: Array<string | { level: string }>): string;
export declare function metricLabel(o: { reality: string; level: string }): { basis: string; reality: string; level: string; text: string };
export declare function deviceKey(ref: string, inputs?: Record<string, unknown> | null): string;
export declare function splitDeviceKey(key: string): { ref: string; inputs: Record<string, unknown> | null };
export declare function definitionAt<T>(t: T, addr: string, inputs?: Record<string, unknown> | null): T;
export declare function checkFactory(design: unknown, definitionOf: (unit: Record<string, unknown>) => unknown): Array<{ rule: string; message: string; units?: string[] }>;
