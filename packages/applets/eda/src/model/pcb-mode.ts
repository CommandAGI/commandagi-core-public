/**
 * PCB MODE — "Add Planes", then hold every footprint on the plane it is drawn on.
 *
 * > Jacob: "be able to drag footprints or view their component ghosts directly in the PCB edit mode
 * > of a 3D part."
 *
 * The mode is three derivations over a 3D document, in this order, and nothing else:
 *
 *   1. **ADD PLANES.** `model/layer-planes.ts`'s `generateLayerPlanes` — W4's derivation from the
 *      cross-section. Every conductor layer earns a datum plane a sketch can be drawn on, and every
 *      drawn-on layer earns a semantic tag group with the stack's own order and colour. The plane
 *      FEATURES it writes are then resolved into `doc.planes` (`model/datum-planes.ts`), which is
 *      the join W4 and W3b left open: the generator writes features, `terminals.ts` reads the
 *      resolved map, and only the kernel rebuild filled it.
 *   2. **HOLD THE FOOTPRINTS.** Each placed component whose footprint declares a copper layer gets a
 *      PLANAR ASSEMBLY CONSTRAINT on that layer's plane
 *      (`@commandagi/app-3d-design/model/planar-mate`). Its three remaining parameters are READ OFF
 *      its current placement, so entering the mode moves nothing — the constraint records where the
 *      part already is, it does not decide where it goes.
 *   3. **BAND THE LIST.** `withPcbBands` records the four bands as a presentation preference.
 *
 * All three are idempotent, so this runs on every stack edit with nothing to keep in step by hand.
 *
 * ── WHY IT IS HERE AND NOT IN `app-3d-design` ────────────────────────────────────────────────────
 *
 * The same argument `layer-planes.ts` and `ratsnest.ts` already make: `app-eda` depends on
 * `app-3d-design` and not the reverse, so this is the only package that can see a `LayerStack` AND a
 * `ThreeDDocument`. Step 2 is the one genuinely new thing, and it is 40 lines because both halves
 * already existed.
 *
 * ── A COMPONENT THAT DOES NOT FIT THE MODE IS REPORTED, NOT SKIPPED ──────────────────────────────
 *
 * A footprint whose layer the stack does not declare, or whose layer earns no plane, is a real defect
 * in the document, and `skipped` names it with a reason so a panel can show a list rather than a
 * silence. That is the difference between "there are no components on this board" and "your four
 * components are all on a layer that does not exist".
 *
 * A PLACEMENT WITH NO FOOTPRINT IS NOW TWO DIFFERENT THINGS, and telling them apart is the repair.
 * This function used to pass over every one of them with `continue; // a mechanical placement holds
 * nothing, by declaration.` — and MEASURED on `interf_u.kicad_pcb`, 23 of 47 `externalPart` features
 * took that branch, because a footprint's MODEL BODIES are placements with no footprint too. Nothing
 * in the data distinguished "mechanical body" from "footprint authoring failed", so the mode's whole
 * advertised property — telling "there are no components" apart from "your components are on a layer
 * that does not exist" — was unavailable for half the document.
 *
 * `ExternalPartRef.component` is that distinction, DECLARED by the projection. A body of a held
 * component is listed in {@link PcbModeEntry.bodies}: it is held, transitively and by derivation,
 * because `applyPlanarMates` composes its pose from its component's. Anything else is listed in
 * {@link PcbModeEntry.mechanical} — a mounting hole's solid, a stiffener — which is a real answer
 * rather than a silence.
 */

import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import {
  addPlanarMate,
  applyPlanarMates,
  planarMateOf,
  projectPoseOntoPlane,
  setPlanarMateParams,
} from "@commandagi/3d-core/planar-mate";
import { withPcbBands } from "@commandagi/3d-core/pcb-bands";
import { documentPlane, withResolvedDatumPlanes } from "@commandagi/3d-core/datum-planes";
import { derivedLayers, generateLayerPlanes, type LayerPlaneGeneration, type LayerPlaneOptions } from "./layer-planes";
import type { LayerStack } from "./layer-stack";

/** A feature id. `app-3d-design` keeps its `Id` alias module-private; it is a string. */
type Id = string;

/** The planar mate id for a component. Derived, so re-entering the mode is idempotent. */
export function componentMateId(component: Id): string {
  return `planar__${component}`;
}

export interface HeldComponent {
  component: Id;
  mate: string;
  layer: string;
  plane: Id;
}

export interface SkippedComponent {
  component: Id;
  reason: string;
}

/** A model body carried by a held component — held by DERIVATION rather than by a mate of its own. */
export interface ComponentBody {
  body: Id;
  component: Id;
}

export interface PcbModeEntry {
  doc: ThreeDDocument;
  /** What W4's generator did — planes, tag groups, removals. */
  layers: LayerPlaneGeneration;
  held: HeldComponent[];
  /** Components the mode could not hold, each with the sentence explaining why. */
  skipped: SkippedComponent[];
  /** Model bodies that move with a held component. Counted, never silently passed over. */
  bodies: ComponentBody[];
  /** Placements that are neither a footprint nor a body of one: genuinely mechanical. */
  mechanical: Id[];
}

/**
 * The copper layer a placement's footprint sits on — the first one its pads actually name.
 *
 * `CopperLayerRef.plane` is carried back because its ABSENCE is meaningful: W16 made it optional for
 * a conductor on a CURVED surface, where the sketch is mounted on an unwrapped domain and there is
 * no plane at all. A planar assembly constraint cannot hold such a part, and saying so by name is
 * the point — silently holding it on the stack's plane would put a moulded interconnect flat.
 */
function footprintLayer(feature: Feature): { name: string; plane: Id | undefined } | null {
  if (feature.type !== "externalPart" || !feature.footprint) return null;
  const declared = new Map<string, { name: string; plane?: Id }>(
    feature.footprint.layers.map((l) => [l.name, l]),
  );
  for (const pad of feature.footprint.pads) {
    const layer = declared.get(pad.layer);
    if (layer) return { name: layer.name, plane: layer.plane };
  }
  const first = feature.footprint.layers[0];
  return first ? { name: first.name, plane: first.plane } : null;
}

/**
 * HOLD EVERY PLACED FOOTPRINT ON ITS LAYER PLANE, without moving anything.
 *
 * The parameters are read off the component's CURRENT placement through
 * `projectPoseOntoPlane` — so a board that was already laid out keeps its layout exactly, and a part
 * that was sitting off the plane is snapped ONTO it, which is the constraint doing its job on the
 * one gesture that establishes it. An already-held component is re-read the same way rather than
 * re-created, so this is idempotent and a second run reports the same `held` list.
 */
export function holdFootprintsOnLayerPlanes(
  doc: ThreeDDocument,
  stack: LayerStack,
): {
  doc: ThreeDDocument;
  held: HeldComponent[];
  skipped: SkippedComponent[];
  bodies: ComponentBody[];
  mechanical: Id[];
} {
  const planeOfLayer = new Map(derivedLayers(stack).map((l) => [l.name, l.planeId]));
  const held: HeldComponent[] = [];
  const skipped: SkippedComponent[] = [];
  const bodies: ComponentBody[] = [];
  const mechanical: Id[] = [];
  let next = doc;

  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!feature || feature.type !== "externalPart") continue;
    if (!feature.footprint) {
      // TWO ANSWERS, NOT ONE SILENCE. See this module's docblock: a body of a held component is held
      // by derivation and is counted; anything else is genuinely mechanical and is named as such.
      if (feature.component) bodies.push({ body: id, component: feature.component });
      else mechanical.push(id);
      continue;
    }
    const layer = footprintLayer(feature);
    if (!layer) {
      skipped.push({
        component: id,
        reason:
          `its footprint declares no copper layer, so there is no plane to hold it on. A footprint ` +
          `pad has two coordinates and only means something in the plane it was drawn for.`,
      });
      continue;
    }
    if (layer.plane === undefined) {
      skipped.push({
        component: id,
        reason:
          `its footprint is on copper layer "${layer.name}", which declares no datum plane — the ` +
          `conductor is mounted on an UNWRAPPED curved surface (a moulded interconnect). A planar ` +
          `assembly constraint holds a part on a PLANE, and holding this one on the stack's plane ` +
          `would lay a curved-surface part flat.`,
      });
      continue;
    }
    const stackPlane = planeOfLayer.get(layer.name);
    if (stackPlane === undefined) {
      skipped.push({
        component: id,
        reason:
          `its footprint is on copper layer "${layer.name}", which the ${stack.domain} stack ` +
          `"${stack.id}" does not declare. That is a dangling reference between the placement and ` +
          `the cross-section, not a layer to invent.`,
      });
      continue;
    }
    if (stackPlane === null) {
      skipped.push({
        component: id,
        reason:
          `layer "${layer.name}" is not a conductor, so it earns no datum plane and nothing can be ` +
          `held on it. A plane is somewhere a conductor can live.`,
      });
      continue;
    }
    // `documentPlane`, not `next.planes[…]`: W4's generator authors datum-plane FEATURES and
    // `doc.planes` is a MATERIALISATION of them, so a board that has been generated but not yet
    // materialised carries the plane as a feature and nothing else. That is the seam
    // `model/datum-planes.ts` exists to close, and `addPlanarMate` already resolves it this way —
    // reading the raw map here made the two disagree, and this function's own docstring promises
    // that it holds "independent of the plane generator having run in the same call".
    const plane = documentPlane(next, stackPlane);
    if (!plane) {
      skipped.push({
        component: id,
        reason:
          `layer "${layer.name}" implies datum plane "${stackPlane}", which this document does not ` +
          `carry — neither as a named plane nor as a datum-plane feature. Run the plane generator ` +
          `first; the planes are derived from the stack.`,
      });
      continue;
    }

    const current = next.features[id];
    const placement =
      current && current.type === "externalPart" ? current.placement : feature.placement;
    const projected = projectPoseOntoPlane(plane, placement);
    const params = {
      u: projected.u,
      v: projected.v,
      rotationDeg: projected.rotationDeg,
      side: projected.side,
    };
    const existing = planarMateOf(next, id);
    next = existing
      ? // THE PLANE IS WRITTEN TOO, and it has to be. A footprint's copper layer is editable, and
        // this branch re-projects the pose against the NEW plane (`plane`, resolved from
        // `stackPlane` above). Writing that pose through a mate that still named the OLD plane
        // reported a plane the mate does not hold — a nearest fit dressed as a success, which the
        // brief forbids outright. Measured before the fix: R1 held on F.Cu, its footprint edited to
        // B.Cu, the mode re-entered — `held` said `…B_Cu__plane`, the mate still said
        // `…F_Cu__plane`, the part stayed at F.Cu's 1.5512 mm elevation, and `unheldComponents`
        // returned `[]` because the derived placement was self-consistent with the stale plane.
        setPlanarMateParams(next, id, { ...params, plane: stackPlane })
      : addPlanarMate(next, { id: componentMateId(id), component: id, plane: stackPlane, ...params });
    held.push({ component: id, mate: componentMateId(id), layer: layer.name, plane: stackPlane });
  }

  return { doc: applyPlanarMates(next), held, skipped, bodies, mechanical };
}

/**
 * ENTER PCB MODE on a 3D document: planes, then held footprints, then bands.
 *
 * Pure and idempotent. Running it twice on an unchanged stack and document returns a deep-equal
 * document, which is what makes it safe to run on every stack edit.
 */
export function enterPcbMode(
  doc: ThreeDDocument,
  stack: LayerStack,
  options: LayerPlaneOptions,
): PcbModeEntry {
  const layers = generateLayerPlanes(doc, stack, options);
  // THE GENERATOR PRODUCES PLANE *FEATURES*; `terminals.ts` resolves a `CopperLayerRef` through the
  // RESOLVED map. Materialising the datum arithmetic here is the join between W4 and W3b that
  // nothing had walked across — without it a generated-but-not-rebuilt board reports
  // `layer-plane-missing` for every pad, and neither the constraint nor the autoplacer can run.
  const resolved = withResolvedDatumPlanes(layers.doc);
  const { doc: withMates, held, skipped, bodies, mechanical } = holdFootprintsOnLayerPlanes(
    resolved,
    stack,
  );
  return { doc: withPcbBands(withMates), layers, held, skipped, bodies, mechanical };
}
