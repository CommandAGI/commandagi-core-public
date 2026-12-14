/** Types for sim-engine.js (the one simulation engine, docs/formats.md § simulations). */
import type { SimScene, SimLayout } from '../../domain/world/sim.js';
export interface EngineBody { id: string; rb: RapierBody; spec: Record<string, unknown> & { id: string; type?: string }; index: number }
/** The subset of a Rapier rigid body a caller reads. */
export interface RapierBody { translation(): { x: number; y: number; z: number }; rotation(): { x: number; y: number; z: number; w: number }; linvel(): { x: number; y: number; z: number }; mass(): number }
/** A body (`body`), or a robot's link (`robot`, `link`: the joint it turns with). */
export interface GrabCommand { verb: 'grab'; body?: string; robot?: string; link?: string; local: number[]; target: number[]; stiffness?: number; damping?: number; max_force?: number; max_speed?: number }
/** A force drag of one particle of a cloth or a rod set. */
export interface GrabParticleCommand { verb: 'grab'; particles: string; index: number; target: number[]; stiffness?: number; max_force?: number }
/** A target trajectory (sim-engine.js `trackCommand`): a body's point pulled toward a target moving along `path`. */
export interface TrackCommand { verb: 'track'; id: string; body: string; path: { at: number; to: number[]; q?: number[] }[]; local?: number[]; loop?: boolean; stiffness?: number; damping?: number; max_force?: number; max_speed?: number; turn_stiffness?: number; turn_damping?: number; max_torque?: number; hold_weight?: boolean }
/** A robot's target trajectory: its servos' targets along a planned motion of joint targets (radians; domain/world/trajectories.js). */
export interface RobotTrackCommand { verb: 'track'; id: string; robot: string; path: { at: number; targets: Record<string, number> }[]; loop?: boolean }
export interface Track { id: string; body: EngineBody; local: number[]; t0: number; points: { at: number; to: number[]; q?: number[] }[]; turns: boolean; loop: boolean; stiffness: number; damping: number; max_force: number; max_speed: number; turn_stiffness: number; turn_damping: number; max_torque: number; force: number[]; point: number[] | null; carry: number[] | null }
export interface RobotTrack { id: string; robot: unknown; t0: number; points: { at: number; v: number[] }[]; index: number[]; loop: boolean }
/** Where a track's target is at engine time `t` (and its orientation, when the track turns the body). */
export declare function trackAt(tr: Track, t: number): { to: number[]; q: number[] | null };
/** A rod's free end pushed into a socket (world/sim-rod.js seatRod): the mouth and axis in the world now, metres. */
export type SeatCommand = { verb: 'seat'; particles: string; node: number; socket: string } | { verb: 'seat'; particles: string; node: number; body?: string; at: number[]; axis: number[]; depth: number; retention: number };
export type SimCommand = GrabCommand | GrabParticleCommand | TrackCommand | RobotTrackCommand | { verb: 'untrack'; id?: string } | { verb: 'drag'; target: number[] } | { verb: 'release'; pin?: boolean } | { verb: 'ops_set'; system: string; station?: string; routing?: string; op?: string; location?: string; order?: string; set: Record<string, unknown> } | { verb: 'ops_state'; system: string } | { verb: 'ops_events'; system: string; from?: number; most?: number } | SeatCommand | { verb: 'move'; body: string; to: number[]; q?: number[] };
export declare class SimEngine {
    constructor(scene: SimScene, opts?: { rapier?: unknown; overrides?: Record<string, number> });
    readonly scene: SimScene;
    readonly values: Record<string, number>;
    readonly hz: number;
    readonly dt: number;
    readonly layout: SimLayout;
    readonly recordEvery: number;
    readonly frameSize: number;
    readonly bodies: Map<string, EngineBody>;
    readonly bodyList: EngineBody[];
    readonly vars: Float64Array;
    readonly particles: Array<{ spec: Record<string, unknown> & { id: string; kind: string }; set: { count: number; x: Float64Array; s: Float64Array; tag: Float64Array } }>;
    tracks: Map<string, Track | RobotTrack>;
    /** What it was built from, and every act on it since (sim-save.js). */
    readonly source: { scene: SimScene; overrides: Record<string, number> };
    readonly history: Array<Record<string, unknown> & { step: number }>;
    grab: null | { body: EngineBody | null; robot: unknown; joint: number; point: number[] | null; target: number[]; force: number[] };
    get t(): number;
    get steps(): number;
    /** Contact point in metres, inward world normal, normal impulse in N s. */
    forEachBodyContact(id: string, visit: (other: EngineBody, point: number[], normal: number[], impulse: number) => void): void;
    step(): void;
    /** The current value of a scene name (`us.stock`, `oil.us.inflow`, `t` …), undefined when the scene has none. */
    read(name: string): number | undefined;
    /** The kernels, one per system, in the scene's order (an economic system's kernel is `createEconomy`'s). */
    readonly systems: Array<{ spec: Record<string, unknown> & { id: string; kind: string }; names: string[]; slots: number[]; kernel: unknown }>;
    run(n: number, opts?: { record?: boolean }): Float64Array[];
    apply(cmd: SimCommand): { step: number; t: number; effective?: Record<string, number>; state?: unknown };
    /** Continues an operations system from a state `ops_state` gave, at the step it was saved. */
    resumeOps(id: string, state: unknown): void;
    /** The operations events each system made since the last call, by system id (docs/formats.md § factories). */
    drainOpsEvents(): Record<string, Array<{ t: number; ev: string; seq: number; [k: string]: unknown }>>;
    frame(out?: Float64Array): Float64Array;
    /** Each rod end that can go into a socket and its connector state (world/sim-touch.js). */
    connectors(): import('../../domain/world/sim-touch.js').SimConnector[];
    expr(src: string): () => number;
    reset(): void;
    dispose(): void;
}
