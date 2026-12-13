/**
 * W7/W8 — WHAT THE BOARD VIEW DOES WITH PCB MODE, as a value rather than as a closure.
 *
 * ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────────────────────────────
 *
 * It was a `useMemo` in `ui/components/Board3D.tsx`, and its only guard was a SOURCE-TEXT SCAN over
 * that component's own bytes. A verifier killed the surface three ways while every regex kept
 * matching — the memo returning `{ doc: null, skipped: [], refusal: null }` after calling
 * `enterPcbMode` and throwing the answer away SURVIVED the full 689-test suite — because a scan
 * cannot distinguish "the call site exists" from "the call site runs". The four mutations the
 * previous report cited as KILLED were edits to the exact literals the regexes assert, so their
 * verdicts were tautological.
 *
 * This is the same code out of the component, so every one of those claims is a claim about
 * something a test can CALL. `ui/lib/ratsnest-view.ts` was extracted for the identical reason one
 * work package over; what is left in the component is JSX.
 *
 * ── AND THE WRITE-BACK, WHICH IS WHAT MAKES THE MODE A MODE ─────────────────────────────────────────
 *
 * `Board3D` re-derives its `ThreeDDocument` from the circuit on every render, so a mate parameter
 * written into that document alone is discarded on the next keystroke. {@link graphWithMates} writes it
 * back where the board lives: mate (u, v, θ) → the part's placement, in the circuit document, which
 * the editor then saves. The chain closes:
 *
 *     drag / autoplace → mate parameters → part placement → re-projection → pads → pinned sketch
 *     points → route
 *
 * THE MAPPING IS AN IDENTITY, NOT A CONVENTION. `footprintPlacementFeature` mints a placement at
 * `[at.x, -at.y, elevation]` and every generated layer plane has u = +X, v = +Y, so a mate's
 * `(u, v)` IS `(at.x, -at.y)` and its `rotationDeg` IS the footprint's `rot`. Asserted over all 24
 * placements of `interf_u.kicad_pcb` in `model/pcb-mode-real-board.test.ts`.
 */

import type { Id } from "@commandagi/3d-core/ids";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { planarMates } from "@commandagi/3d-core/planar-mate";
import { enterPcbMode, type HeldComponent, type SkippedComponent } from "../../model/pcb-mode";
import type { PcbThreeDProjection } from "../../lib/model/board-3d-bridge";
import type { OpGraph } from "@commandagi/document/graph";
import { DocumentBoard } from "../../lib/model/board-view";

/** One of the four bands, as a row a panel can draw. */
export interface PcbBandRow {
  id: string;
  name: string;
  count: number;
}

/** Everything W7's mode contributes to one render of one board. */
export interface PcbModeView {
  /** The HELD document, or `null` when the mode could not be entered at all. */
  doc: ThreeDDocument | null;
  /** The four bands with their member counts — clause 1's render, as data. */
  bands: readonly PcbBandRow[];
  held: readonly HeldComponent[];
  /** Components the mode could not hold, each with the sentence explaining why. */
  skipped: readonly SkippedComponent[];
  /** Model bodies carried by a held component — held by derivation, counted rather than skipped. */
  bodyCount: number;
  /** Placements that are neither a footprint nor a body of one. */
  mechanical: readonly Id[];
  /**
   * Bodies that CANNOT follow their component: `fallbackFeature` emits a `meshBody`, whose vertices
   * are baked in world coordinates and which carries no placement at all. Reported rather than
   * quietly left behind when a part moves.
   */
  unmovableBodyCount: number;
  /** Why the mode is not entered, in the refusal's own words. */
  refusal: string | null;
}

export function pcbModeView(projection: PcbThreeDProjection): PcbModeView {
  const empty = {
    doc: null,
    bands: [],
    held: [],
    skipped: [],
    bodyCount: 0,
    mechanical: [],
    unmovableBodyCount: 0,
  } as const;
  const { stack, planeOptions } = projection.layers;
  if (!stack || !planeOptions) return { ...empty, refusal: null };
  try {
    // `projection.layers.planeOptions` rather than a literal `{ base: "plane_xy", datumOffsetMm: 0 }`:
    // the anchor is arithmetic off the mesh path's board thickness (−0.035 mm on the demo board) and a
    // caller that guessed zero regenerates every layer plane one foil thickness away from the copper
    // tagged onto the same layer — and it looks right.
    const entry = enterPcbMode(projection.document, stack, planeOptions);
    return {
      doc: entry.doc,
      bands: (entry.doc.presentation?.groups ?? []).map((group) => ({
        id: group.id,
        name: group.name,
        count: group.members.length,
      })),
      held: entry.held,
      skipped: entry.skipped,
      bodyCount: entry.bodies.length,
      mechanical: entry.mechanical,
      unmovableBodyCount: projection.proceduralFallbackCount,
      refusal: null,
    };
  } catch (error) {
    // A REFUSAL IS SHOWN, NOT SWALLOWED. `enterPcbMode` throws when a mate cannot be derived at all,
    // and that sentence is the whole value of it — a board whose components are on a layer the
    // cross-section does not declare must not render identically to a clean one.
    return { ...empty, refusal: error instanceof Error ? error.message : String(error) };
  }
}

/** What a placement gesture changed, and the footprint it belongs to. */
export interface MateWrite {
  component: Id;
  u: number;
  v: number;
  rotationDeg: number;
}

/**
 * WRITE EVERY HELD COMPONENT'S MATE PARAMETERS BACK INTO THE CIRCUIT.
 *
 * `placementOf` maps a placement FEATURE id to the part it was minted from — the projection carries it
 * (`PcbThreeDComponent.footprintId`) precisely so this join is a declaration and not a name match. A
 * component the map names but the board does not hold is REFUSED rather than skipped: writing some of
 * a run's moves and dropping the rest is a board nobody authored.
 */
export function graphWithMates(
  graph: OpGraph,
  doc: ThreeDDocument,
  placementOf: ReadonlyMap<Id, string>,
): OpGraph {
  const board = new DocumentBoard(graph);
  const parts = new Set(board.footprints().map((f) => f.id));
  let wrote = 0;
  for (const mate of planarMates(doc)) {
    const part = placementOf.get(mate.component);
    if (part === undefined) continue;
    if (!parts.has(part))
      throw new Error(
        `the board has no part "${part}", which this document's placement "${mate.component}" was ` +
          `projected from. The mate parameters cannot be written back to a part that is not there, and ` +
          `writing the others would save a board that is half of two different layouts.`,
      );
    board.setFootprintPlacement(part, mate.u, -mate.v, ((mate.rotationDeg % 360) + 360) % 360);
    wrote++;
  }
  if (wrote === 0)
    throw new Error(
      `no held component in this document maps to a part on the board, so a save would write the ` +
        `board back unchanged while reporting that a placement moved. Enter PCB mode first.`,
    );
  return board.graph;
}
