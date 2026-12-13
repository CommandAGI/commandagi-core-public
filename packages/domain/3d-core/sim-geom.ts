// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): the vector and id types the moved dynamics declarations use.
/**
 * THE TWO PRIMITIVES THE SIMULATION VOCABULARY IS BUILT ON, and nothing else.
 *
 * `Vec3` is declared FOUR times in `app-3d-design` alone — `ui/kernel/geom.ts`,
 * `ui/store/dynamicsHelpers.ts`, `model/observation.ts`, and re-exported from `model/types.ts` — which
 * is harmless for a tuple alias and is exactly how a package everyone depends on ends up with four
 * spellings of a real quantity. (`sim/` had five for gravity. See
 * `docs/records/decisions/2026-08-28-simulation-is-inverted-not-duplicated.md`.)
 *
 * They live here rather than being imported from the CAD package because that is the whole point of the
 * carve-up: this package must not depend on an application. They are structural aliases, so every
 * existing declaration remains assignable and nothing has to change to adopt them.
 */

/** A point or vector in 3D. */
export type Vec3 = [number, number, number];
/** A point or vector in 2D. */
export type Vec2 = [number, number];
/** A stable identifier for a node in a document or a body in a world. */
export type Id = string;
