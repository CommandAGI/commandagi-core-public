// Build the Kernel { occ, gcs } the editor's engine expects, headless. OccApiImpl wraps one OCCT 8 kernel
// (occt-wasm, `./occ.ts`); `@commandagi/gcs-core/node` hands the engine the SAME PlaneGCS backend the editor (and
// Draw) use, over the installed WASM (pre-initialized at boot, about 14 ms, so the backend's per-group factory stays
// synchronous as the engine expects).
//
// A kernel that trapped (out of memory, a WebAssembly trap: ./kernel-trap.ts) is not used again. The next `getKernel`
// records the reset (`kernelResets`, the service's `/v1/health`), tells the caches that hold its shapes to forget them
// (`onKernelReset`), and loads a fresh WebAssembly instance.
import { loadOcct } from "./occ.js";
import { watchTraps, type WatchedKernel } from "./kernel-trap.js";
import { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import type { GcsApiImpl } from "@commandagi/gcs-core";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import type { ConstraintBackend } from "@commandagi/2d-core/sketch";

export interface NodeKernel {
  occ: InstanceType<typeof OccApiImpl>;
  gcs: GcsApiImpl;
}

/**
 * The most memory the kernel may take, in MiB (`THREED_KERNEL_MAX_MIB`; at least the module's 16 MiB initial memory).
 * Unset: the module's own maximum, 4 GiB. An allocation past it fails inside the kernel, which is then reset.
 */
const MAX_MIB = Number(process.env.THREED_KERNEL_MAX_MIB) || 0;

let kernelPromise: Promise<NodeKernel> | null = null;
let watched: WatchedKernel | null = null;
const resetHooks = new Set<(reason: string) => void>();

/** The kernel resets of this process: how many, and the last one's time and the trap that caused it. */
export const kernelResets: { count: number; last: { at: string; reason: string } | null } = { count: 0, last: null };

/** Run `hook` when the kernel is replaced: a cache of its shapes or results forgets them (their handles name nothing in the next). */
export function onKernelReset(hook: (reason: string) => void): void {
  resetHooks.add(hook);
}

/** The trap the process's kernel threw (its operation and words), or null while it has not trapped. */
export function kernelTrap(): string | null {
  return watched?.trap() ?? null;
}

/** Drop the process's kernel: the next `getKernel` loads a fresh one. Recorded in `kernelResets` and the log. */
export function resetKernel(reason: string): void {
  kernelResets.count++;
  kernelResets.last = { at: new Date().toISOString(), reason };
  console.error(`3d-design-eval: the 3D kernel trapped (${reason}); it is reset, and the next request runs on a fresh one`);
  kernelPromise = null;
  watched = null;
  for (const hook of resetHooks) hook(reason);
}

/** The process's one kernel; a fresh one when the last one trapped. */
export function getKernel(): Promise<NodeKernel> {
  const trap = kernelTrap();
  if (trap) resetKernel(trap);
  return (kernelPromise ??= (async () => {
    const memory = MAX_MIB ? new WebAssembly.Memory({ initial: 256, maximum: Math.max(256, Math.ceil(MAX_MIB * 16)) }) : undefined;
    const [gcs, occt] = await Promise.all([createNodePlaneGcs(), loadOcct(memory ? { memory } : {})]);
    const w = watchTraps(occt);
    watched = w;
    const occ = new OccApiImpl(w.occt);
    // The SAME ConstraintBackend the editor injects into graphics' `solveSketch`, so the server solve
    // and the client solve are one mapping over one solver (docs/architecture/platform/GEOMETRY_2D_OPS.md, S4).
    gcs satisfies ConstraintBackend;
    return { occ, gcs } as NodeKernel;
  })());
}
