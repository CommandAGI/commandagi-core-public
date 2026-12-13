/** Types for sim-bodies.js (robots of bodies placed by their definitions: docs/formats.md § a person in the scene). */
export declare const LOOK_FIELDS: readonly string[];
export declare const LOOK_BOUNDS: Readonly<Record<string, [number, number]>>;
export declare function lookProblems(look: unknown, where: string): string[];
export declare function floatingDynamics(definition: unknown): Record<string, any> | null;
export declare const bodyId: (unit: string, node: string) => string;
export declare function resolveLook(dynamics: unknown, look: unknown, where?: string, id?: string): Record<string, any> | null;
export declare function variedLook(d: unknown, id: string, bodyOverride?: string | null): Record<string, any>;
export interface LookShape { body: string; sliders: Record<string, number>; corners: [number, number][]; coefficients: number[]; s: number; stature_m: number }
export declare function lookShape(lookDef: unknown, look: unknown): LookShape | null;
export declare function lookFrames(definition: unknown, look: unknown): { frames: Map<string, unknown>; point(node: string, p: number[]): number[]; shape: LookShape | null; mass: Map<string, number> };
export declare function lowerBodyRobot(definition: unknown, entry: Record<string, any>, where?: string): { bodies: Record<string, any>[]; constraints: Record<string, any>[]; particles: Record<string, any>[]; restParticles?: Record<string, any>[]; look: Record<string, any> | null; carried: Map<string, string | null>; shape: LookShape | null; rest?: Record<string, { p: number[]; q: number[] }> };
export interface PlacedPerson { id: string; device: string; definition: unknown; look: Record<string, unknown> | null; at: number[]; yaw: number; /** Hidden (docs/fpv-walker.md § decisions 5): it touches only fixed bodies, and no view draws it. */ ghost?: true; /** Unposed (rest) body poses when `entry.joints` posed the bodies at start, for sim-mesh.js skinnedLook. */ rest?: Record<string, { p: number[]; q: number[] }>; carried: Map<string, string | null>; cloths: { id: string; garment: string; vertices: number[]; around: number }[]; strands: { id: string; garment: string; holds: string; strands: number[][][] }[] }
export declare function placeBodyRobots<S extends Record<string, any>>(scene: S, devices?: Record<string, unknown>): { scene: S; people: PlacedPerson[] };
export declare function bodyUnits(scene: unknown): Map<string, { bodies: Set<string>; constraints: Set<string> }>;
