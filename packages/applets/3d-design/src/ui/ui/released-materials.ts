/**
 * Materials taken out of a view, and the shader programs they hold. three.js destroys a program when the last material
 * that uses it is disposed, and a rebuild makes equal materials again (every answer of a build, a body's look, a rod's
 * strands, the port markers): each program was compiled again, and each compile stops the page's thread until the GPU
 * process is done with it. The exocortex helmet's first open linked 60 programs of 42 distinct (docs/verification.md,
 * 2026-11-07). So a released material is disposed only after its view drew a frame with no batch build pending (the
 * batches' materials are the replacements, 600 ms after the last change), and one that is the last holder of a program
 * is kept, by the program's cache key in its renderer, until {@link KEEP} others are kept: the next material that draws
 * the same finds its program.
 */
import type * as THREE from "three";

const released = new Set<THREE.Material>();
/** Past this many, the released materials are let go whatever is pending: a view that never settles does not grow. */
const MOST = 1024;
/** The materials kept for their programs, per renderer, oldest first. */
const KEEP = 96;
const keepers = new WeakMap<THREE.WebGLRenderer, { held: Map<THREE.Material, string[]>; keys: Set<string> }>();

/** Take `m` out of use: it is let go by the next {@link disposeReleased} (a texture of its own is the caller's). */
export function releaseMaterial(m: THREE.Material): void {
  released.add(m);
}

/** The cache keys of the programs `m` was drawn with in `renderer` (three.js keeps them on the material's properties). */
function programKeys(renderer: THREE.WebGLRenderer, m: THREE.Material): string[] {
  const programs = (renderer.properties.get(m) as { programs?: Map<string, unknown> }).programs;
  return programs ? [...programs.keys()] : [];
}

/**
 * Let the released materials go, after a frame `renderer` drew: when its view builds no batch next (`settled`), or when
 * too many wait. Each is disposed, but the first to hold a program not kept yet, which is kept instead.
 */
export function disposeReleased(renderer: THREE.WebGLRenderer, settled = true): void {
  if (!settled && released.size < MOST) return;
  let mine = keepers.get(renderer);
  if (!mine) keepers.set(renderer, (mine = { held: new Map(), keys: new Set() }));
  for (const m of released) {
    const fresh = programKeys(renderer, m).filter((k) => !mine.keys.has(k));
    if (!fresh.length) {
      m.dispose();
      continue;
    }
    for (const k of fresh) mine.keys.add(k);
    mine.held.set(m, fresh);
  }
  released.clear();
  for (const [m, keys] of mine.held) {
    if (mine.held.size <= KEEP) break;
    mine.held.delete(m);
    for (const k of keys) mine.keys.delete(k);
    m.dispose();
  }
}

/** The view of `renderer` ends: every material released or kept for it is disposed. */
export function disposeAll(renderer: THREE.WebGLRenderer): void {
  for (const m of released) m.dispose();
  released.clear();
  for (const m of keepers.get(renderer)?.held.keys() ?? []) m.dispose();
  keepers.delete(renderer);
}
