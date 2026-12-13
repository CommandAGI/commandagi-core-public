// @ts-nocheck — verbatim cad-x engine; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
/**
 * Sheet-metal flat-pattern math. The developed (flat) length added by a bent
 * flange is the straight wall length plus the bend allowance — the arc length
 * of the neutral fibre through the bend.
 */

export const DEFAULT_K_FACTOR = 0.44;

/** Bend allowance: arc length of the neutral axis through a bend. */
export function bendAllowance(
  angleRad: number,
  radius: number,
  thickness: number,
  k = DEFAULT_K_FACTOR,
): number {
  return Math.abs(angleRad) * (radius + k * thickness);
}

