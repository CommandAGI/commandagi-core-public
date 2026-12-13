/** Worlds (docs/worlds-and-runs.md, docs/addresses.md): types for worlds.js. */
import type { FollowPolicy, NormalizedFollow } from "./follow.js";
export interface WorldUnit {
  uid: string; name: string; device: string; position: number[]; rotation: number;
  /** The hardware release the unit was built from: a ref to its `.release.tsx`. */
  release?: string;
  [k: string]: unknown;
}
export interface WorldDoc {
  name: string;
  from?: string;
  model?: string;
  /** The parts of the model that a run moves: a definition's link tree, each joint and emit naming its unit (pose.js modelPose). */
  links?: Record<string, unknown>[];
  description?: string;
  space?: { origin_mm: number[]; size_mm: number[] };
  units: WorldUnit[];
  view?: Record<string, unknown>;
  /** Its follow policies (docs/follow.md). */
  policies?: FollowPolicy[];
}
export declare const UNIT_ID: RegExp;
export { validRef, mayAppend } from "./refs.js";
export declare const validModelPath: (p: unknown) => boolean;
/** Validates strictly; returns the world or throws naming what is wrong. */
export declare function validateWorld<T>(w: T): T;
/** The units a world or a design places, checked by one rule (designs.js reads a design's with it). */
export declare function validateUnits<T>(units: T[], opts?: { where?: string; taken?: Set<string> }): T[];
/** The world as read from its file at `addr`: its fields with `id` and `address`, each unit's `deviceAddress`. */
export declare function readWorld(doc: unknown, addr: string): Omit<WorldDoc, "policies"> & { policies?: NormalizedFollow[]; id: string; address: string; fromAddress?: string; units: (WorldUnit & { deviceAddress: string; releaseAddress?: string; calibrationAddress?: string })[] };
export declare const worldModelAddress: (w: { model?: string; address?: string } | null | undefined) => string | null;
/** world.tsx as saved. */
export declare function exportWorld(w: unknown): string;
export declare function worldBounds(w: unknown, margin?: number): { min: number[]; max: number[]; height: number };
