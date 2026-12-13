/**
 * The client's kernel facade.
 *
 * It used to load BOTH WASM kernels in the browser: OpenCASCADE (b-rep solid modelling) and PlaneGCS
 * (2D constraint solving). They are four orders of magnitude apart — 63 MB against 497 KB — and they
 * answer at completely different rates, which is why only one of them is still here.
 *
 *  • **PlaneGCS stays.** It constrains how things move WHILE EDITING: dragging a constrained sketch
 *    point re-solves on every `pointermove`, measured at ~14 ms. Putting that behind a network makes
 *    the tightest loop in CAD unusable, and at half a megabyte it does not have to move.
 *  • **OpenCASCADE is gone.** It runs on COMMIT of a feature edit, not per pointer sample, and the
 *    server already runs the identical engine (`packages/applets/3d-design/eval`) — the same `rebuild()`,
 *    with only the loader swapped. A client asks `/observe` and reads the answers out of the payload
 *    through `payloadOcc` (`./occ/payload.ts`), synchronously, with no kernel at all.
 *
 * The argument, and the branches rejected, are in
 * `docs/records/decisions/2026-08-18-occt-leaves-the-browser-planegcs-stays.md`. The short version is that
 * this is a consumer, mobile-first product, and the loader here already carried an iOS-specific
 * workaround because 62 MB does not fit in a WKWebView's memory budget.
 */
import type { WasmLoadProgress } from "./progress";
import type { OccApi } from "./occ/api";
import { loadPlaneGcs, resetPlaneGcs, type GcsApi } from "@commandagi/gcs-core";
import { PLANEGCS_WASM_URL, PLANEGCS_INDEX_URL } from "@commandagi/appkit-ui/contract";

export type { WasmLoadProgress } from "./progress";
export type { OccApi } from "./occ/api";
export type { GcsApi } from "@commandagi/gcs-core";
export type { ShapeHandle, FaceHandle, EdgeHandle, VertexHandle, MeshData } from "./occ/api";
export * from "./geom";

export interface Kernel {
  occ: OccApi;
  gcs: GcsApi;
  /**
   * The engine the rebuild makes its solids with (`model/geometry.ts`). Absent: OCCT over `occ`. Another engine comes
   * with `occ = occFromRead(geometry)`, so a feature that is not behind the boundary yet fails by name.
   */
  geometry?: import("../model/geometry").Geometry;
}

/**
 * Load (once) the SKETCH SOLVER — the only kernel that still runs in the browser.
 *
 * Returns fast: PlaneGCS is 497 KB, so what used to be a 63 MB download with a progress bar and an
 * iOS memory workaround is now a normal module load. `onProgress` is kept because
 * {@link EditorSurfaceProps.onLoadProgress} and the host's single loading animation are built around
 * it, and because it stays honest if a future kernel is heavy again.
 *
 * The instance is `@commandagi/gcs-core`'s page-wide one, so Draw and this editor share one PlaneGCS
 * and the sketch toolbar reads the same instance through `loadedPlaneGcs()`. WHERE it is hosted is this
 * deployment's fact (`contract.ts`); how it loads is the package's.
 */
export async function loadSketchSolver(onProgress?: (p: WasmLoadProgress) => void): Promise<GcsApi> {
  const started = Date.now();
  const gcs = await loadPlaneGcs({ indexUrl: PLANEGCS_INDEX_URL, wasmUrl: PLANEGCS_WASM_URL });
  onProgress?.({ stage: "ready", percent: 100, elapsedMs: Date.now() - started });
  return gcs;
}

/**
 * Drop the cached solver.
 *
 * The OpenCASCADE version of this existed for a specific and much nastier reason: a fatal WASM fault
 * (heap corruption from an uncatchable C++ exception, typically a degenerate boolean) poisoned the
 * singleton so every later op faulted, and the editor had to be able to throw the instance away rather
 * than silently brick. That failure mode LEFT WITH THE KERNEL — a corrupted b-rep heap is now the
 * server's problem, and its blast radius is one warm container that the pool reaps. This remains for
 * the ordinary case of tearing down between documents.
 */
export function resetKernel(): void {
  resetPlaneGcs();
}
