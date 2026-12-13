/**
 * THE EXPLODED VIEW (the view cube's "Exploded" row, `display.explode`, and a capture's `explode` view): how far each
 * body stands from its place. `explode` is a percent: 0 is the assembly as built, 100 the view fully exploded.
 *
 * A body whose `<body explode={[x, y, z]}>` says where it goes (mm, from its place, at 100 %) travels that line: an
 * engine's stages along its shaft, a drone's canopy up and its battery down. A body of a placed file (`<id>/<its body>`
 * at any depth) travels with the nearest of its ids that says one, so a placed board moves as one part. A body that
 * says none moves straight away from the middle of the bodies by its own distance from it times the percent, so the
 * gaps between parts grow with the design's size rather than by a fixed length. No React and no three.js.
 */
export type Vec3 = [number, number, number];

/** The `explode` a body travels: its own, else its nearest enclosing placement's (`a/b/c` → `a/b` → `a`). */
export function declaredExplode(bodyId: string, meta: Readonly<Record<string, { explode?: Vec3 } | undefined>>): Vec3 | null {
  for (let id = bodyId; id; id = id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "") {
    const e = meta[id]?.explode;
    if (Array.isArray(e) && e.length === 3 && e.every(Number.isFinite)) return e;
  }
  return null;
}

/** Where a body stands from its place (mm) at `percent` of the exploded view. */
export function explodeOffset(center: Vec3, modelCenter: Vec3, declared: Vec3 | null, percent: number): Vec3 {
  const k = Math.max(0, percent) / 100;
  if (!k) return [0, 0, 0];
  if (declared) return [declared[0] * k, declared[1] * k, declared[2] * k];
  return [(center[0] - modelCenter[0]) * k, (center[1] - modelCenter[1]) * k, (center[2] - modelCenter[2]) * k];
}

/**
 * The percent at `u` (0..1) of an exploded view played once: held as built, opened, held open, closed, held as built
 * (a fifth of the time each), each move eased in and out so no part starts or stops with a jolt.
 */
export function explodeCycle(u: number): number {
  const ease = (x: number) => x * x * (3 - 2 * x);
  const t = Math.min(1, Math.max(0, u)) * 5;
  if (t < 1) return 0;
  if (t < 2) return 100 * ease(t - 1);
  if (t < 3) return 100;
  if (t < 4) return 100 * (1 - ease(t - 3));
  return 0;
}
