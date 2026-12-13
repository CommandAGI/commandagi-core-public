/**
 * W7/W8 CLAUSE 3 — THE 3D-VIEWPORT DRAG, as a value rather than as a pointer handler.
 *
 * ── WHAT WAS ACTUALLY MISSING ────────────────────────────────────────────────────────────────────
 *
 * The record was corrected once already and the correction is the reason this file is small.
 * `Board3D.tsx` was reported as having "no mate write"; that was FALSE
 * ([[2026-09-03-board3d-already-writes-a-mate-parameter-only-the-drag-gesture-is-missing]]) —
 * `commitMates` / `moveComponent` / `onSave={saveBoard}` is a fully wired write path and has been since
 * `5ac564fb`. What did not exist was a POINTER GESTURE in the 3D viewport, which `PcbModePanel.tsx`'s
 * own comment named. So this is a gesture on top of a mechanism, not a mechanism.
 *
 * ── THE THREE THINGS IT MUST DO, AND WHERE EACH ONE IS ───────────────────────────────────────────
 *
 * ```
 *   pointer ──▶ ∩ the mate's plane ──▶ WORLD DELTA ──▶ mate (u,v) ──▶ pads ──▶ pinned points ──▶ route
 *   └ app-3d-design/ui/ui/Viewport.tsx ┘ └ model/planar-drag-gesture ┘ └ model/pad-projection ┘
 *                                                                      ↓
 *                                                       graphWithMates → the part placement
 * ```
 *
 * 1. **IT WRITES THE PLACEMENT THE MATE HOLDS.** {@link pcbDragCommit} goes through `planarDragCommit`
 *    → `planarDragBy` → `setPlanarMateParams`, which is the ONE writer. A gesture that wrote a 2D
 *    position instead is overwritten by the next `applyPlanarMates` — the component SNAPS BACK — and
 *    `unheldComponents` names it before that happens. Both are asserted in `pcb-drag.test.ts`.
 * 2. **INTERACTION PREVIEWS; COMMIT EVALUATES.** The viewport translates the already-rendered bodies
 *    while the pointer is down and touches no document. The graph runs once, here, on pointer-up.
 * 3. **THE PADS FOLLOW AND THE TRACE RE-ROUTES.** `planarDragCommit` runs `projectPadPins`, so every
 *    sketch point pinned to a moved pad follows in the same commit — the one-directional solve chain
 *    (`3d-core/solve-chain.ts`), end to end and with no kernel in it.
 *
 * ── WHY A BODY THAT CANNOT FOLLOW IS EXCLUDED BY NAME ────────────────────────────────────────────
 *
 * A footprint with no linkable 3D model is projected as a `meshBody` box whose vertices are baked in
 * BOARD coordinates and which carries no placement at all — `PcbModeView.unmovableBodyCount` already
 * counts them. Dragging one would move the mate, move the pads, and leave the box behind: copper and
 * model disagreeing, which is the defect W3b measured wearing a third costume. So such a component is
 * not draggable and {@link PcbDragSurface.excluded} says so in a sentence, rather than the grab
 * silently doing nothing. On `interf_u.kicad_pcb` that is exactly 1 of 25 footprints; 23 are
 * draggable and the 24th is the logo the projection already refuses.
 */

import type { Id } from "@commandagi/3d-core/ids";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { PlanarDragTarget } from "@commandagi/app-3d-design/ui/ThreeDScene";
import { documentPlane } from "@commandagi/3d-core/datum-planes";
import { planarMates } from "@commandagi/3d-core/planar-mate";
import { planarDragCommit } from "@commandagi/3d-core/pad-projection";
import type { OpGraph } from "@commandagi/document/graph";
import { graphWithMates } from "./pcb-mode-view";

/** The half of `PcbThreeDComponent` a drag needs: the placement, and the bodies drawn for it. */
export interface DraggableComponentInput {
  placementId: string | null;
  featureIds: readonly string[];
  footprintRef: string;
}

/** A component the mode holds but the viewport may not drag, and the sentence saying why. */
export interface ExcludedComponent {
  component: Id;
  label: string;
  reason: string;
}

export interface PcbDragSurface {
  /** The draggable component a rendered body belongs to, or `null` — the viewport's whole question. */
  targetOf: (bodyId: string) => PlanarDragTarget | null;
  /** Every draggable component, keyed by its placement feature. Exposed so a test can count them. */
  targets: ReadonlyMap<Id, PlanarDragTarget>;
  /** Held components with no body that can follow them. Never silent. */
  excluded: readonly ExcludedComponent[];
}

const EMPTY: PcbDragSurface = { targetOf: () => null, targets: new Map(), excluded: [] };

/**
 * WHICH COMPONENTS THE VIEWPORT MAY DRAG, AND ON WHICH PLANE.
 *
 * Driven by the MATES rather than by the projection's component list: a mate is what makes a
 * placement movable at all, and reading the plane off it is what makes the drag land exactly on the
 * parameter the constraint holds. The projection contributes only the body ids, which it declares
 * (`PcbThreeDComponent.featureIds`) so that no name-matching happens here.
 */
export function pcbDragSurface(
  doc: ThreeDDocument | null,
  components: readonly DraggableComponentInput[],
): PcbDragSurface {
  if (!doc) return EMPTY;
  const bodiesOf = new Map<string, DraggableComponentInput>();
  for (const component of components)
    if (component.placementId) bodiesOf.set(component.placementId, component);

  const targets = new Map<Id, PlanarDragTarget>();
  const byBody = new Map<string, PlanarDragTarget>();
  const excluded: ExcludedComponent[] = [];

  for (const mate of planarMates(doc)) {
    const projected = bodiesOf.get(mate.component);
    const label = projected?.footprintRef || mate.component;
    const plane = documentPlane(doc, mate.plane);
    if (!plane) {
      excluded.push({
        component: mate.component,
        label,
        reason:
          `its mate names layer plane "${mate.plane}", which this rebuild does not hold — there is ` +
          `no plane to drag it in.`,
      });
      continue;
    }
    // A BODY FOLLOWS ITS COMPONENT ONLY IF IT SAYS SO. `withComponentFrame` writes `component` and
    // `localPlacement` together or neither, and `applyPlanarMates` re-derives the pose of exactly
    // those; a `meshBody` declares neither and is baked in board coordinates. The placement feature
    // itself is included because a footprint that renders its own body renders it there.
    const follows = [mate.component, ...(projected?.featureIds ?? [])].filter((id) => {
      if (id === mate.component) return true;
      const feature = doc.features[id];
      return (
        !!feature &&
        feature.type === "externalPart" &&
        feature.component === mate.component &&
        !!feature.localPlacement
      );
    });
    if (follows.length <= 1 && (projected?.featureIds.length ?? 0) > 0) {
      excluded.push({
        component: mate.component,
        label,
        reason:
          `its package is a generated box baked in board coordinates, so it cannot follow a drag. ` +
          `Move it with the placement fields, or link a 3D model to it.`,
      });
      continue;
    }
    const target: PlanarDragTarget = {
      component: mate.component,
      bodies: follows,
      planeOrigin: [plane.origin[0], plane.origin[1], plane.origin[2]],
      planeNormal: [plane.normal[0], plane.normal[1], plane.normal[2]],
    };
    targets.set(mate.component, target);
    for (const body of follows) byBody.set(body, target);
  }

  return { targetOf: (bodyId) => byBody.get(bodyId) ?? null, targets, excluded };
}

/** What a committed drag produced — the circuit to save, and what followed the component. */
export interface PcbDragResult {
  /** The circuit with this component's mate parameter written into its part's placement. */
  graph: OpGraph;
  /** The held document the write was taken from: placement, pads and pinned points already moved. */
  doc: ThreeDDocument;
  /** The mate parameters after the move — the numbers the panel's own fields show. */
  u: number;
  v: number;
  rotationDeg: number;
  /** Pad-pinned sketch points that followed. The trace end of the chain, counted. */
  movedPoints: number;
}

/**
 * COMMIT ONE DRAG — the whole chain from a world delta to the bytes that get saved.
 *
 * Everything except `onSave` and `setState`, so the claim "a drag moves the mate parameter and
 * survives a rebuild" is a claim about a function a test calls rather than about a React closure.
 *
 * It THROWS with the refusal's own sentence — `PlanarMateError` when the component is not held or the
 * parameters would not be finite, and `graphWithMates`'s when the part the placement was
 * projected from is not on the board. A drag that cannot be written back must say which of those it
 * was; the surface renders the sentence.
 */
export function pcbDragCommit(args: {
  doc: ThreeDDocument;
  graph: OpGraph;
  component: Id;
  translation: [number, number, number];
  placementOf: ReadonlyMap<Id, string>;
}): PcbDragResult {
  const committed = planarDragCommit(args.doc, args.component, { translation: args.translation });
  return {
    graph: graphWithMates(args.graph, committed.doc, args.placementOf),
    doc: committed.doc,
    u: committed.mate.u,
    v: committed.mate.v,
    rotationDeg: committed.mate.rotationDeg,
    movedPoints: committed.moved.length,
  };
}
