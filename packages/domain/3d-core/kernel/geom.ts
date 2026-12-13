// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
/**
 * Minimal geometry types the pure document model needs (Vec3/Vec2). The full geom kernel
 * (vector math V, frames, plane projection) lives in the web editor (deployments/platform/cloudflare/web-app-worker/.../cad/kernel/geom.ts)
 * because it is only used by the three-based rebuild/render layers that stay client-side. The
 * package re-creates only the plain tuple types so the document/types layer is self-contained and
 * usable server-side (the agent editor tools) without dragging in the kernel.
 */

/** A point or vector in 3D. */
export type Vec3 = [number, number, number];
/** A point or vector in 2D (sketch space). */
export type Vec2 = [number, number];
