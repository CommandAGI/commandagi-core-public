"use client";
// The sketch solver, loaded LAZILY — only once a document holds a sketch or the sketch tool is armed.
//
// PlaneGCS is `@commandagi/gcs-core`'s one page-wide instance: the same one the 3D editor loads, so
// opening both costs one download. WHERE it is hosted is this deployment's fact
// (`@commandagi/appkit-ui/contract`); the package loads it. Until it is ready the editor still edits a
// sketch's structure and says the solve is pending — it never shows an unsolved sketch as solved.

import { useEffect, useState } from "react";
import { loadPlaneGcs, loadedPlaneGcs, type GcsApi } from "@commandagi/gcs-core";
import { PLANEGCS_INDEX_URL, PLANEGCS_WASM_URL } from "@commandagi/appkit-ui/contract";

export type SketchSolverState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; backend: GcsApi }
  | { status: "error"; message: string };

export function useSketchSolver(wanted: boolean): SketchSolverState {
  const [state, setState] = useState<SketchSolverState>(() => {
    const backend = loadedPlaneGcs();
    return backend ? { status: "ready", backend } : { status: "idle" };
  });
  const status = state.status;
  useEffect(() => {
    if (!wanted || status === "ready" || status === "loading") return;
    let alive = true;
    setState({ status: "loading" });
    loadPlaneGcs({ indexUrl: PLANEGCS_INDEX_URL, wasmUrl: PLANEGCS_WASM_URL }).then(
      (backend) => alive && setState({ status: "ready", backend }),
      (e: unknown) => alive && setState({ status: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      alive = false;
    };
    // `status` is read to decide whether to start; a load in flight is not restarted by its own update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  return state;
}
