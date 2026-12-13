/** Types for sim-robots.js (a simulation's robots: docs/formats.md § simulations, robots). Metres, radians. */
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
export type Mat3 = number[][];
export interface RobotJoint { name: string; lo: number; hi: number; kp: number; kv: number; damping: number; friction: number; armature: number; maxTorque: number; maxVelocity: number; [k: string]: unknown }
/** A robot's chain, links and gripper, read from a definition's dynamics. */
export interface RobotModel { address: string; name: string; joints: RobotJoint[]; chain: number; links: Array<Record<string, unknown>>; gripper: Record<string, unknown> | null; base: Placement; baseHulls: Vec3[][]; tip: Vec3; source: Record<string, unknown> | null }
export interface Placement { p: Vec3; R: Mat3 }
export interface Forward { base: Placement; frames: Placement[]; axes: Vec3[]; origins: Vec3[]; tool: Placement }
export declare const ROBOT_FIELDS: string[];
export declare function axisAngle(axis: Vec3, t: number): Mat3;
export declare function quatOf(R: Mat3): Quat;
export declare function matrixOf(q: Quat): Mat3;
/** Throws naming what is missing when the definition carries no dynamics, or limits it does not declare. */
export declare function robotModel(definition: unknown, where?: string): RobotModel;
export declare function placeRobot(entry: { id: string; at: Vec3; yaw?: number; tilt?: number; joints: Record<string, number> }, model: RobotModel): { id: string; at: Vec3; yaw: number; tilt: number; q: number[] };
/** At `at`, front tilted up by `tilt` about its own x, then turned by `yaw` about z: Rz(yaw)·Rx(−tilt). */
export declare const placement: (r: { at: Vec3; yaw?: number; tilt?: number }) => Placement;
export declare function forward(model: RobotModel, q: number[], place: Placement): Forward;
export declare function chainPoints(fk: Forward, model: RobotModel): Vec3[];
export declare function inverse(model: RobotModel, seed: number[], place: Placement, opts: { to: Vec3; axis?: Vec3 | null; along?: Vec3 | null; iterations?: number; damping?: number; tolerance?: number }): { q: number[]; error: number; angle: number; iterations: number };
export declare function positionJacobian(model: RobotModel, fk: Forward): Vec3[];
export declare const robotFields: (joints: string[]) => string[];
export declare function homeJoints(definition: unknown, model: RobotModel): Record<string, number>;
/** Each servo joint's map to the scene robot's joint, by name. */
export declare function servoMap(channel: unknown, model: RobotModel, calibration?: unknown, tree?: unknown): Record<string, { toRad(steps: number): number | null; toSteps(rad: number): number | null }>;
/** A scene robot's recorded joints as its unit's servo-bus state records, or null when the frames hold none. */
export declare function robotStates(args: { fields: string[]; frames: number[][]; started: string; robot: string; definition: unknown; channel: unknown }): { t: string; src: 'sim'; kind: 'state'; status: string; values: Record<string, number> }[] | null;
