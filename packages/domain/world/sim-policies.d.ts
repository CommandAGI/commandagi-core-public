/** Types for sim-policies.js (the control policies of a scene: docs/formats.md § simulations, policies). */
export declare const POLICY_KINDS: readonly string[];
export declare const policyPrincipal: (spec: { id: string }) => string;
export interface PolicyStep { commands: ({ verb: string } & Record<string, unknown>)[]; predict: Record<string, unknown>; phase: string }
export interface Policy { id: string; kind: string; by: string; hz: number; act(input: { t: number; frame: Float64Array; sensors?: unknown[] }): PolicyStep }
export declare function createPolicy(spec: Record<string, any>, ctx: { scene: unknown; layout: unknown; robots?: Record<string, unknown>; [k: string]: unknown }): Policy;
/** The refs of the files a scene's policies read besides definitions (a locomotion policy's `model`), each once, as the scene writes them. */
export declare const policyFileRefs: (scene: { policies?: Record<string, any>[] } | null | undefined) => string[];
export declare function validatePolicies(s: unknown, ctx: unknown): void;
export declare function bodyPose(layout: unknown, frame: ArrayLike<number>, id: string): { p: number[]; q: number[]; v: number[]; w: number[] };
