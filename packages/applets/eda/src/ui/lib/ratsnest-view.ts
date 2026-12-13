/**
 * (c) — WHAT THE BOARD VIEW SHOWS FOR THE RATSNEST, as a value rather than as a closure.
 *
 * ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────────────────────────────
 *
 * This was twelve lines inside `ui/components/Board3D.tsx`'s `useMemo`, and it was the whole of surface
 * (c)'s reachability: whether the diff is KEPT across renders that recomputed nothing, and whether a
 * refusal's SENTENCE survives the catch that receives it. Both had already been wrong once — the diff
 * was discarded outright and the catch was a bare `catch {}` — and both were repaired in the source
 * with nothing watching. MEASURED: two mutations restoring exactly those defects (`diff: diffRef.current`
 * → `diff: null`, and the bound `refusal` → `null`) each survived the package's whole 682-test suite,
 * because no test in it imports `Board3D.tsx` at all.
 *
 * A React component cannot be driven here (no DOM, and the tree pulls in three.js). This function can:
 * it is the same code, out of the component, so the claim "a crosshair reaches a user" is a claim about
 * something a test can call. What is LEFT in the component is one JSX block handing these four fields to
 * `RatsnestPanel`, which `model/pcb-mode-real-board.test.ts` source-scans with positive controls.
 *
 * ── THE TWO THINGS IT DECIDES ───────────────────────────────────────────────────────────────────────
 *
 *   • `RatsnestOverlay.refresh` returns a diff ONLY when it recomputed — a refresh that finds nothing
 *     moved returns `diff: null`, correctly, since recomputing to say the same thing is the cache this
 *     design removes. But the panel must keep saying what the design says across renders that changed
 *     nothing, so the LAST COMPUTED diff is carried forward. It is dropped by a refusal, so it can never
 *     describe a document that no longer produces it.
 *   • A ratsnest that cannot be derived at all — an ambiguous correspondence, a pad whose layer plane is
 *     gone, an annotation outside its producer's closure — is a REFUSAL, and its sentence is the whole
 *     value of it. On the FIRST refresh nothing has ever been published, so `readAll` is `[]`; a surface
 *     that gates its words behind that renders a board with an ambiguous correspondence identically to a
 *     clean one. The sentence is returned so the surface can show it either way.
 */

import type { OpGraph } from "@commandagi/document/graph";
import type {
  DerivedAnnotation,
  DerivedAnnotationLayer,
  DerivedRead,
} from "@commandagi/3d-core/derived-annotations";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { ratsnestMarkers, type RatsnestDiff, type RatsnestOverlay } from "../../model/ratsnest";

/** Everything surface (c) draws or says for one render of one pair of documents. */
export interface RatsnestView {
  /** The crosshairs, or none — already filtered to a FRESH read by {@link ratsnestMarkers}. */
  annotations: readonly DerivedAnnotation[];
  /** Every producer the derived layer holds for this document, for the producer rows. */
  reads: readonly DerivedRead[];
  /** The last COMPUTED diff, or `null` when there is none to describe. */
  diff: RatsnestDiff | null;
  /** Why there is no diff, in the refusal's own words. */
  refusal: string | null;
}

export function ratsnestView(input: {
  overlay: RatsnestOverlay;
  layer: DerivedAnnotationLayer;
  /** Absent on a board imported without its schematic — a real state, not a missing input. */
  circuit: OpGraph | undefined;
  doc: ThreeDDocument;
  /** The last diff this surface computed, carried across renders that recomputed nothing. */
  lastDiff: RatsnestDiff | null;
}): RatsnestView {
  const { overlay, layer, circuit, doc, lastDiff } = input;
  if (!circuit) return { annotations: [], reads: [], diff: null, refusal: null };
  try {
    const refreshed = overlay.refresh(circuit, doc);
    return {
      annotations: [...ratsnestMarkers(refreshed.read)],
      reads: layer.readAll(doc),
      diff: refreshed.diff ?? lastDiff,
      refusal: null,
    };
  } catch (error) {
    return {
      annotations: [],
      reads: layer.readAll(doc),
      diff: null,
      refusal: error instanceof Error ? error.message : String(error),
    };
  }
}
