import type { RebuildResult } from "../model/rebuild";

const EMPTY_REBUILD_ERRORS: Readonly<Record<string, string>> = Object.freeze({});

/**
 * Stable external-store snapshot for the embedded scene while its first rebuild is pending.
 * React compares selector results by identity, so the empty fallback must never be allocated inline.
 */
export function selectSceneRebuildErrors(state: {
  rebuildResult: RebuildResult | null;
}): Readonly<Record<string, string>> {
  return state.rebuildResult?.errors ?? EMPTY_REBUILD_ERRORS;
}
