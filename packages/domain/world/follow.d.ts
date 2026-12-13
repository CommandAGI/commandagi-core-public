/** Follow policies (docs/follow.md): types for follow.js. Angles are rad, speeds rad/s, accelerations rad/s², times ms. */
export interface FollowPolicy {
  id: string;
  kind: "follow";
  robot: string;
  channel?: string;
  reality: "physical" | "simulation";
  leader: { unit: string; channel?: string; run: "twin" | "physical" | string };
  map?: Record<string, string>;
  hz?: number;
  maxSpeed?: number;
  maxAccel?: number;
  divergence?: number;
  divergenceMs?: number;
  leaderTimeoutMs?: number;
  onStop?: "hold" | "torque-off";
}
export type FollowDefaults = { hz: number; maxSpeed: number; maxAccel: number; divergence: number; divergenceMs: number; leaderTimeoutMs: number; onStop: "hold" | "torque-off" };
export type NormalizedFollow = FollowPolicy & FollowDefaults;
export type FollowDirection = "sim-control" | "digital-twin" | "teleop" | "replay";
export type FollowState = "waiting" | "following" | "holding" | "stopped";
export interface JointSample { t: number; angles: Record<string, number> }
export interface JointRange { name: string; min: number; max: number }
export declare const FOLLOW_DEFAULTS: Readonly<FollowDefaults>;
export declare const followPrincipal: (spec: { id: string }) => string;
export declare function validateFollow(spec: unknown, world: { kind?: string; units?: { uid: string }[] } | null | undefined, options?: { definitions?: Record<string, unknown> }): NormalizedFollow;
export declare function followDirection(spec: Pick<FollowPolicy, "reality" | "leader">): FollowDirection;
export declare function jointRangesRad(channel: unknown, def?: unknown, calibration?: unknown): JointRange[];
export interface Follower {
  readonly state: FollowState;
  step(input: { t: number; leader: JointSample | null; follower: JointSample | null }): { goals: Record<string, number> | null; stop: null | { reason: string; action: "hold" | "torque-off" }; state: FollowState };
}
export declare function createFollower(spec: Partial<FollowPolicy> & { id?: string }, options: { joints: JointRange[] }): Follower;
