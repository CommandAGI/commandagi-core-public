/**
 * Load progress for a WASM kernel — the shape {@link EditorSurfaceProps.onLoadProgress} and the host's
 * single loading animation are built around.
 *
 * Its own module because it outlived the thing it was written for. It lived in `occ/loader.ts`, which
 * existed to report progress on a 63 MB download; that loader is gone from the client, and a type every
 * surface imports should not keep a deleted subsystem's file alive.
 */
export interface WasmLoadProgress {
  /** Current loading stage. */
  stage: "downloading" | "compiling" | "instantiating" | "ready";
  /** Progress percentage (0-100), or undefined when the phase is indeterminate. */
  percent?: number;
  /** Bytes loaded so far (download stage). */
  bytesLoaded?: number;
  /** Total bytes, when the server said. */
  totalBytes?: number;
  /** Elapsed time in milliseconds. */
  elapsedMs: number;
}
