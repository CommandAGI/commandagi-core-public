/** Types for pose.js (a unit's pose from its channels' records; docs/devices.md). Only what typed callers import. */
export type Rotation = number[][];
export interface NodeMotion {
    /** 3×3, rows. */
    R: Rotation;
    /** mm. */
    p: number[];
}
/**
 * Forward kinematics of a link tree: every linked node's rigid motion from the pose it is drawn in, in the model's frame
 * (mm): x' = R·x + p. `values` is { channel id: { joint: value } }; a joint without a value stays as drawn (`held`).
 */
export function linkTransforms(
    links: ReadonlyArray<Record<string, unknown>>,
    values?: Record<string, Record<string, number>>,
    channels?: ReadonlyArray<unknown>,
    options?: { travel?: Record<string, number>; frames?: Map<string, NodeMotion> | null },
): { nodes: Map<string, NodeMotion>; posed: string[]; held: string[]; spun: string[]; undriven: string[]; glow: Map<string, number[]> };
/** What is wrong with `links` against the channels and the model's node names (empty: nothing). */
export function checkLinks(links: unknown, channels: unknown, nodes: Set<string>): string[];
/** A joint's channel value when its driving motor is at `degrees` (a `per_turn` joint). */
export function jointValueAt(joint: unknown, degrees: number, declared: unknown): number;
