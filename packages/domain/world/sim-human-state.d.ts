/** Human internal physiology, mind (personality/emotions/beliefs/thoughts), Hill-type muscles, and living reflexes. */

export const PHYSIOLOGY_DEFAULTS: Readonly<Record<string, number>>;
export const PHYSIOLOGY_PARAMS_DEFAULTS: Readonly<Record<string, number>>;
export const PHYSIOLOGY_BOUNDS: Readonly<Record<string, readonly [number, number]>>;
export const PERSONALITY_DEFAULTS: Readonly<Record<string, number>>;
export const EMOTION_DEFAULTS: Readonly<Record<string, number>>;
export const PERSONALITY_KEYS: readonly string[];
export const EMOTION_KEYS: readonly string[];
export const THOUGHT_KINDS: readonly string[];
export const MAX_THOUGHTS: number;
export const MAX_BELIEFS: number;
export const MUSCLE_DEFAULTS: Readonly<Record<string, number>>;

export function physiologyProblems(spec: unknown, where?: string): string[];
export function resolvePhysiology(defPhys: unknown, entryPhys: unknown): { state: Record<string, number>; params: Record<string, number>; record: boolean } | null;
export function physiologySystemId(unit: string): string;
export function buildPhysiologySystem(unit: string, resolved: { state: Record<string, number>; params: Record<string, number>; record: boolean }): Record<string, unknown>;
export function physiologyCommandProblem(cmd: unknown): string | null;

export function mindProblems(spec: unknown, where?: string): string[];
export function resolveMind(defMind: unknown, entryMind: unknown): {
    personality: Record<string, number>;
    emotions: Record<string, number>;
    beliefs: { id: string; statement: string; confidence: number; valence: number; about?: string }[];
    thoughts: { t: number; text: string; kind: string; salience: number }[];
    gaze: { mode: string; at?: number[]; target?: string } | null;
} | null;
export function mindCommandProblem(cmd: unknown): string | null;
export function applyMindCommand(mind: Record<string, unknown>, cmd: Record<string, unknown>, t: number): void;
export function stepMind(mind: Record<string, unknown>, phys: Record<string, number> | null, dt: number): number;

export function muscleProblems(spec: unknown, where?: string): string[];
export function resolveMuscles(defMuscles: unknown, entryMuscles: unknown, muscleMacro?: number): Record<string, number> | null;
export function hillForceVelocity(vNorm: number, eccentricMax?: number): number;
export function hillForceLength(q: number, limits?: number[]): number;
export function stepHillMuscle(
    state: { act: number; target?: number },
    meas: { q: number; dq: number; target: number; kp: number; kd: number; maxTorque?: number; limits?: number[] },
    phys: { fatigue?: number; arousal?: number; stress?: number } | null,
    cfg: Record<string, number>,
    dt: number
): { torque: number; cap: number; stiffness: number; damping: number; power: number; act: number };

export function emotionFaceWeights(mind: Record<string, unknown> | null, phys: Record<string, number> | null, t: number, activity?: string, faceNames?: Set<string> | null): Record<string, number>;
export function breathPostureDelta(phys: Record<string, number> | null, mind: Record<string, unknown> | null, t?: number): {
    joints: Record<string, number>;
    speedScale: number;
    gestureScale: number;
};
