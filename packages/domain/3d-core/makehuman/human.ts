/**
 * THE COMPOSED PORT — parameters plus resolved target bytes in, a body plus its joint frame out.
 *
 * This module exists to make the ordering constraint structural rather than a thing every caller has to
 * remember:
 *
 *   1. morph **all 19,158** vertices
 *   2. stand the result on the ground
 *   3. take the **125 joint centroids**
 *   4. **then** slice to the 13,380-vertex body and split it at the UV seams
 *
 * Steps 3 and 4 in the other order lose the rig silently and irrecoverably — see `joints.ts`.
 *
 * FETCHING IS NOT THIS MODULE'S JOB. Target bytes arrive already resolved, so the whole port stays pure
 * and testable and works identically in a Worker, in a browser, and under `node --test`. The loader that
 * turns `solveMacroTargets` output into `AppliedTarget[]` is `loader.ts`.
 */

import { DM_TO_MM, decodeTarget, type BaseMesh } from "./format";
import { jointFrames, jointFrameMap, type JointFrame } from "./joints";
import type { MacroParameters } from "./macro";
import { feetOnGround, morphBaseMesh, type AppliedTarget } from "./morph";
import { buildBodySurface, type BodySurface } from "./surface";
import {
  refuseYouthSexualAnatomy,
  solveMacroTargets,
  type SolveOptions,
  type WeightedTarget,
} from "./targets";

/** A generated body. Lengths are millimetres on the surface, decimetres on the raw morphed array. */
export interface MakeHumanBody {
  /** The parameters this was built from, echoed so a document can round-trip them. */
  readonly parameters: MacroParameters;
  /** The targets that were applied, with their weights — the reproducible recipe. */
  readonly stack: readonly WeightedTarget[];
  /** The visible body, ready to become a `meshBody` feature. */
  readonly surface: BodySurface;
  /** The 125 joint centroids, in millimetres, in the same frame as {@link surface}. */
  readonly joints: readonly JointFrame[];
  /**
   * The morphed FULL mesh — all 19,158 vertices, in MakeHuman decimetres, standing on the ground.
   *
   * RETAINED, not recomputed. The skeleton declares bone ends as vertex sets reaching past the body
   * slice (`skeleton.ts`), so an armature cannot be built from {@link surface} at all; the array is
   * already allocated here, and keeping the reference is what makes the rig a pure function of a built
   * body rather than something only `buildHuman` is positioned to produce.
   */
  readonly morphed: Float64Array;
  /** Standing height of the body in millimetres, measured on the morphed surface. */
  readonly statureMm: number;
}

/** Resolve a solved stack into decoded targets. Throws on any target the resolver cannot supply. */
export function applyResolvedTargets(
  stack: readonly WeightedTarget[],
  bytesFor: (path: string) => Uint8Array,
): AppliedTarget[] {
  // THE SAFEGUARDING GATE, and it is placed here — before a single byte is fetched — because this is
  // the one funnel every body goes through, including one whose stack was built by hand rather than by
  // `solveMacroTargets`. `targets.ts` explains the constraint; this is the half of it that throws.
  refuseYouthSexualAnatomy(stack);
  return stack.map(({ path, weight }) => {
    const bytes = bytesFor(path);
    // NOT a skip. A macro target the mirror cannot supply would make the body subtly wrong — a missing
    // height family reads as an ordinary short person — so an absent blob has to stop the build.
    if (!bytes || bytes.byteLength === 0) throw new Error(`no bytes for macro target ${path}`);
    return { path, weight, target: decodeTarget(bytes) };
  });
}

/**
 * Build a body. `bytesFor` supplies each solved target's packed bytes; see `loader.ts` for the async
 * fetch-and-cache wrapper around it.
 */
export function buildHuman(
  base: BaseMesh,
  parameters: MacroParameters,
  bytesFor: (path: string) => Uint8Array,
  options: SolveOptions = {},
): MakeHumanBody {
  const stack = solveMacroTargets(parameters, options);
  const applied = applyResolvedTargets(stack, bytesFor);

  // (1) and (2): the full mesh, morphed and stood up. Both the joint cubes and the body ride along.
  const morphed = feetOnGround(base, morphBaseMesh(base, applied));

  // (3) BEFORE (4). The joint cubes are gone the instant the body is sliced out.
  const jointsDm = jointFrames(base, morphed);

  // (4) the visible surface, in millimetres.
  const surface = buildBodySurface(base, morphed);

  const joints: JointFrame[] = jointsDm.map((j) => ({
    name: j.name,
    position: [j.position[0] * DM_TO_MM, j.position[1] * DM_TO_MM, j.position[2] * DM_TO_MM],
    vertexCount: j.vertexCount,
  }));

  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (let i = 1; i < surface.positions.length; i += 3) {
    const y = surface.positions[i]!;
    if (y < low) low = y;
    if (y > high) high = y;
  }

  return { parameters, stack, surface, joints, morphed, statureMm: high - low };
}

/** Convenience: the joint frame of a built body, indexed by name. */
export function bodyJointMap(body: MakeHumanBody): Map<string, JointFrame> {
  return jointFrameMap(body.joints);
}
