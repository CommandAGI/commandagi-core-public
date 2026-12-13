/** Types for sim.js (the simulation format, docs/formats.md § simulations). The scene is the file's JSON. */
export type SimScene = Record<string, unknown> & { name: string; hz: number; record_hz?: number; iterations?: number; length_unit?: number; contact_hz?: number; parameters?: Record<string, { value: number; min?: number; max?: number; step?: number; unit?: string; label?: string }> };
export interface SimLayout {
    fields: string[];
    /** The bodies that move: 13 columns each (x y z qx qy qz qw vx vy vz wx wy wz). */
    bodies: Array<{ id: string; at: number }>;
    /** The fixed bodies: no columns; each one's pose (metres, [x, y, z, qx, qy, qz, qw]), as the scene states it. */
    fixed: Array<{ id: string; pose: number[] }>;
    /** Per robot: each joint's q, qd and target (in the scene's joints order), then its tool pose and held body. */
    robots: Array<{ id: string; at: number; joints: string[] }>;
    /** Per aircraft: sim-flight.js AIRCRAFT_FIELDS (`aircraft.<id>.<field>`). */
    aircraft: Array<{ id: string; at: number }>;
    /** A grid recorded every n-th cell along each axis holds `size` cells per field (`cells` = size[0] × size[1]). */
    grids: Array<{ id: string; at: number; cells: number; size: [number, number]; every: number; fields: string[]; kind: string }>;
    systems: Array<{ id: string; at: number; state: string[]; kind: string; neurons?: { at: number; count: number } }>;
    /** `slots`: the set's slots in frame order when it records fewer than all; `lattice`: a cloth sheet's recorded columns and rows. */
    particles: Array<{ id: string; at: number; max: number; every: number; kind: string; per: number; slots?: number[]; lattice?: { cols: number[]; rows: number[] } }>;
    optics: Array<{ id: string; at: number; detectors: Array<{ id: string; at: number; bins: number }> }>;
    /** Each entity's state (`ent.<id>.<name>`), then per prediction the forecast for this step and its error (`pred.`, `err.`). */
    entities: Array<{ id: string; at: number; vars: string[]; predictions: Array<{ target: string; at: number }> }>;
    /** Each revolute, prismatic, screw or cylindrical constraint's value since it started (`joint.<id>.q`, and `.travel`). */
    joints: Array<{ id: string; at: number; type: string; values: string[] }>;
    /** Each contact pair that reports: what its `report` names (`contact.<id>.count`, `.normal`, `.slip`, `.x` `.y` `.z`). */
    contacts: Array<{ id: string; at: number; values: string[] }>;
}
export declare const JOINT_VALUES: Readonly<Record<string, readonly string[]>>;
export declare const CONTACT_REPORTS: Readonly<Record<"count" | "normal" | "slip" | "point", readonly string[]>>;
export declare const CONTACT_VALUES: readonly string[];
export declare function contactSide(side: string | string[]): string[];
export declare const SHAPES: readonly string[];
export declare const MAX_HULL_PIECES: number;
export declare const MAX_HULLS_POINTS: number;
export declare const GRIDS: readonly string[];
export declare const PARTICLES: readonly string[];
export declare const SYSTEMS: readonly string[];
export declare const MAX_RECORDED_CELLS: number;
export declare const MAX_RECORDED_PARTICLES: number;
/** 0 (not recorded), 1 (all) or n (`record: { every: n }`). */
export declare function recordEvery(record: unknown, where?: string): number;
export declare function recordedSize(size: [number, number], every: number): [number, number];
export declare function sceneOf(file: { name: string; kind?: string; address?: string; description?: string; scene?: Record<string, unknown> }): any;
/** What a simulation host boots and what its `load` takes: the scene a run steps and the address of the file it is of. */
export interface Simulation { of: string; scene: SimScene }
export declare function readSimulation(s: unknown): Simulation;
/** Validates strictly; returns the scene or throws naming what is wrong. */
export declare function validateSim<T>(scene: T): T;
export declare function resolveSim(scene: SimScene, overrides?: Record<string, number>): { scene: SimScene; values: Record<string, number> };
export declare function simLayout(scene: SimScene): SimLayout;
/** The names a system records (economic systems need the scene: their members are its entities). */
export declare function systemState(system: Record<string, unknown>, scene?: SimScene): string[];
/** The precisions a scene may record its frames at (`record_dtype`). */
export declare const RECORD_DTYPES: readonly ['f64', 'f32'];
export declare function simEncoding(scene: SimScene): { type: 'frames'; dtype: 'f64' | 'f32'; fields: string[]; endian: 'little'; fixed?: Record<string, number[]> };
/** A body's pose at a frame: from its columns, or a fixed body's recorded pose (still). Null for a body the scene lacks. */
/** Every body of a layout: the ones that move, then the fixed ones. */
export declare function layoutBodies(layout: SimLayout): Array<{ id: string; at: number; pose?: undefined } | { id: string; pose: number[]; at?: undefined }>;
/** Where a body of `layoutBodies` is at a frame. */
export declare function placeOf(b: { id: string; at?: number; pose?: number[] }, frame: ArrayLike<number>): { p: number[]; q: number[]; fixed?: true };
/** A layout's bodies by id: each moving body's first column and each fixed body's pose. */
export declare function bodyIndex(layout: SimLayout): { at: Map<string, number>; fixed: Map<string, number[]> };
export declare function bodyPose(layout: SimLayout, frame: ArrayLike<number>, id: string): { p: number[]; q: number[]; v: number[]; w: number[]; fixed?: true } | null;
/** A cloth sheet's recorded rows or columns along one axis: every n-th and the last. */
export declare function latticeLine(n: number, every: number): number[];
/** The particle slots a set records (null: every slot), and a cloth sheet's lattice. */
export declare function recordedSlots(p: Record<string, unknown>, every: number): { slots: number[]; lattice: { cols: number[]; rows: number[] } | null } | null;
export declare function particleCapacity(p: Record<string, unknown>): number;
export declare function parseReaction(eq: string): { left: Array<{ name: string; n: number }>; right: Array<{ name: string; n: number }>; reversible: boolean };
export declare function compileExpr(src: string | number, lookup: (name: string) => number | { value: number } | undefined): { fn: (vars: ArrayLike<number>) => number; refs: Set<string> };
export declare const SIM_STATE: Readonly<{ id: 'sim'; dir: 'out'; medium: 'bytes'; format: 'sim-state' }>;
/** A `ground { id, bodies }` command's problem (docs/formats.md § the simulation session), or null. */
export declare const MAX_GROUND_SIDE: number;
export declare const MAX_GROUND_BODIES: number;
export declare function groundProblem(cmd: Record<string, unknown>, taken?: Set<string>): string | null;
/** What a run records of a command: the command, a `ground` by its bodies' ids, shapes, sizes and sha256. */
export declare function commandRecord<C extends Record<string, unknown>>(cmd: C): C | Record<string, unknown>;
export declare const SIM_INPUT: Readonly<{ id: 'sim-input'; dir: 'in'; medium: 'records'; format: 'sim-command' }>;
export declare const SIM_CHECKPOINT: Readonly<{ id: 'sim-checkpoint'; dir: 'out'; medium: 'records'; format: 'sim-checkpoint' }>;
