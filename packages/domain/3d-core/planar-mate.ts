/**
 * THE PLANAR ASSEMBLY CONSTRAINT — a component held on a plane, and the THREE NUMBERS left over.
 *
 * > Jacob: "we will also have an autoplacement algorithm which temporarily considers how to adjust
 * > the components within their already established planes of reference (planar assembly constraint)
 * > for optimizing the objectives."
 *
 * A footprint on a PCB is not a 2D position that a 3D body happens to mirror. It is a placed
 * COMPONENT whose pose is fixed to a copper layer plane in three of its six degrees of freedom
 * (elevation, tip, tilt) and free in the other three (in-plane u, in-plane v, spin about the
 * normal). Those three are the MATE PARAMETERS, and they are the only thing anybody — a drag, the
 * optimiser, an agent tool — is allowed to write.
 *
 * ── WHY A `Placement` IS NOT ALLOWED TO BE AUTHORED HERE ─────────────────────────────────────────
 *
 * `ExternalPartRef.placement` is a full rigid pose. On a mated component it is DERIVED
 * ({@link planarPlacement}) and re-derived by {@link applyPlanarMates}, which is what makes the
 * brief's must-fail control mechanical rather than aspirational: a gesture that writes a pose the
 * mate does not hold is overwritten on the next rebuild — the component SNAPS BACK — and
 * {@link unheldComponents} names it before that happens.
 *
 * There are FIVE ways to be unheld, they fail differently, and they are reported differently:
 *
 *   • `placement-disagrees` — somebody wrote `feature.placement` directly. `movePartLive` in the
 *     editor store did precisely this (it is the live assembly-drag path), and for a mated component
 *     the write is discarded on the next `applyPlanarMates`. The user's drag appears to work and
 *     then undoes itself.
 *   • `body-transform` — somebody wrote `bodyMeta[component].transform`, the gizmo's per-body
 *     placement, which `rebuild.ts` applies to the BODY as a final step and which `componentPads`
 *     cannot see: the body moves, the pads do not, and copper and model disagree. It is the same
 *     defect W3b measured on a rotated footprint, wearing a second costume. {@link applyPlanarMates}
 *     DELETES it — closing a write door does not undo a write that already landed — so it DOES snap
 *     back now, and this docblock said the opposite for as long as the repair had been in the code.
 *     It is still its own `kind` because the SENTENCE differs: the pads never moved, so the user sees
 *     the body jump back rather than a placement being corrected.
 *   • `dangling` — the mate names a plane or a component the document does not carry. There is no pose
 *     to derive at all, `applyPlanarMates` refuses, and this used to be `continue`d past — so the
 *     guard called the document clean and the rebuild threw on it.
 *   • `body-detached` — somebody wrote the `placement` of a MODEL BODY that declares a `component`.
 *     Its pose is derived from its component's, so this snaps back exactly as `placement-disagrees`
 *     does; what makes it its own kind is that the body moved and its component's PADS did not.
 *   • `dangling-body` — a body declares a `component` that is missing, is not a placement, or comes
 *     with no `localPlacement`. Nothing can be composed, so nothing is guessed.
 *
 * ── EVERY WRITER OF A HELD COMPONENT'S POSE, AND WHERE IT IS CLOSED ─────────────────────────────
 *
 * "Both doors are closed by routing every gesture through `planarDragTo`/`planarDragBy`" was FALSE
 * when it was written: only two of the editor's gestures went through them, and at least three other
 * live paths wrote a placed component's pose. Enumerated, and each closed at the ONE place that owns
 * it rather than at each call site:
 *
 *   • the transform gizmo (`store.setBodyTransform`)      → {@link planarDragBy}
 *   • the live assembly drag (`store.movePartLive`)       → {@link planarDragTo}
 *   • the numeric position/orientation fields in `ConstraintsPanel`, AND the mate solver's write-back
 *     for every `externalPart` (`model/assembly.ts`'s `solveAssembly`) — both of which go through
 *     `setComponentPlacement`, which now PROJECTS a held component's requested pose onto its plane
 *     and writes it through {@link setPlanarMateParams}. One door for both, because they were already
 *     one function; closing them at the panel would have left the solver open.
 *   • anything else at all — an agent tool merging a `placement` patch, an import, an undo to a state
 *     authored before the mate existed. These cannot be enumerated, which is why the REBUILD re-derives
 *     ({@link applyPlanarMates}, called first in `ui/model/rebuild.ts`) instead of trusting the list.
 *
 * ── THE FRAME, AND WHY θ IS DEGREES CCW IN (u,v) ─────────────────────────────────────────────────
 *
 * A layer plane carries an origin, a normal and an x-axis; `planeBasis` (model/terminals.ts) turns
 * that into an orthonormal (U, V, N) with `V = N × U`. A mate at (u, v, θ) places the component
 * origin at `origin + u·U + v·V` and rotates its local X to `cosθ·U + sinθ·V`. A pad declared at
 * `(ax, ay)` in the part frame therefore lands at
 *
 *     (u + ax·cosθ − ay·sinθ,  v + ax·sinθ + ay·cosθ)
 *
 * in the plane's own millimetres — an ordinary 2D rotate-then-translate. That is why a placer's
 * decision variables can BE the mate parameters instead of a parallel 2D coordinate system that has
 * to be reconciled: app-eda's `model/planar-autoplace.ts` gives the layout placer `(u, v)` and
 * `rot = −θ` (the placer turns parts the way KiCad does), and its convention test measures the sign.
 *
 * `side: -1` puts the part on the far face of the plane (bottom copper): local Z → −N, local Y
 * mirrored so the rotation stays proper (a rigid placement cannot mirror). `componentPads` accepts
 * either side because it tests |Z·N|, and a bottom-side footprint is a real board.
 */

import type { Id } from "./ids";
import type {
  AssemblyData,
  DatumPlane,
  ExternalPartRef,
  Placement,
  PlanarMate,
  PlanarSide,
  ThreeDDocument,
  Vec3,
} from "./types";
import { planeBasis } from "./terminals";
import { placementCompose, placementDirection } from "./placement";
import { resolveDatumPlanes } from "./datum-planes";

export type { PlanarMate, PlanarSide };

/* ── the constraint ──────────────────────────────────────────────────────────────────────────────── */

/*
 * {@link PlanarMate} and {@link PlanarSide} are declared in `model/types.ts` beside `Mate` and
 * `AssemblyData`, and re-exported above. They live there for the same reason every other document
 * shape does — `AssemblyData.planar` has to name the type, and a document field whose type lives in
 * a module that imports the document is a cycle nobody needs to reason about.
 */

/** A refusal from this module. Every one names the component, the plane, and what was wrong. */
export class PlanarMateError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PlanarMateError";
  }
}

const EPS = 1e-9;

/** Every planar mate on the document, in declaration order. */
export function planarMates(doc: ThreeDDocument): PlanarMate[] {
  return doc.assembly?.planar ?? [];
}

/** The mate holding `component`, or `null`. At most one: {@link addPlanarMate} refuses a second. */
export function planarMateOf(doc: ThreeDDocument, component: Id): PlanarMate | null {
  return planarMates(doc).find((m) => m.component === component) ?? null;
}

/**
 * THE ONE PLANE LOOKUP, resolved ONCE for a whole pass.
 *
 * A layer plane is a datum-plane FEATURE (W4's generator authors features, not entries in
 * `doc.planes`), and `doc.planes` is a materialisation of them. Reading only `doc.planes` here made
 * every mate on a generated-but-not-materialised board read as DANGLING — the same seam
 * `model/datum-planes.ts` exists to close, reopened one module over. `documentPlane` is that lookup;
 * this is it hoisted out of the loop, because resolving the whole feature set once per mate is
 * quadratic on a board with two hundred parts.
 */
function planeLookup(doc: ThreeDDocument): (id: Id) => DatumPlane | null {
  let resolved: Map<Id, DatumPlane> | null = null;
  return (id) => {
    resolved ??= resolveDatumPlanes(doc);
    return resolved.get(id) ?? doc.planes?.[id] ?? null;
  };
}

function requirePlane(doc: ThreeDDocument, mate: PlanarMate, lookup = planeLookup(doc)): DatumPlane {
  const plane = lookup(mate.plane);
  if (!plane) {
    throw new PlanarMateError(
      "planar-mate-plane-missing",
      `planar mate "${mate.id}" holds "${mate.component}" on datum plane "${mate.plane}", which is ` +
        `not in this document. That is a DANGLING reference: the plane the component's pose is ` +
        `derived FROM is gone, so there is no pose to derive and guessing one would put the part ` +
        `somewhere nobody placed it.`,
    );
  }
  return plane;
}

function requireComponent(doc: ThreeDDocument, id: Id, why: string): ExternalPartRef {
  const feature = doc.features[id];
  if (!feature) {
    throw new PlanarMateError(
      "planar-mate-component-missing",
      `${why}: "${id}" is not a feature in this document.`,
    );
  }
  if (feature.type !== "externalPart") {
    throw new PlanarMateError(
      "planar-mate-component-not-a-part",
      `${why}: "${id}" is a "${feature.type}", not a placed component. A planar assembly constraint ` +
        `holds a PLACED PART on a plane; a sketch, an extrude or a hole has no placement to hold.`,
    );
  }
  return feature;
}

/* ── the closed form ─────────────────────────────────────────────────────────────────────────────── */

/** Build a quaternion [x,y,z,w] from an orthonormal right-handed basis, columns (X', Y', Z'). */
function quaternionFromBasis(x: Vec3, y: Vec3, z: Vec3): [number, number, number, number] {
  // Shepperd's method over the rotation matrix R = [X' Y' Z'] (column-major), branching on the
  // largest diagonal term so the square root is never taken of a value near zero.
  const m00 = x[0];
  const m10 = x[1];
  const m20 = x[2];
  const m01 = y[0];
  const m11 = y[1];
  const m21 = y[2];
  const m02 = z[0];
  const m12 = z[1];
  const m22 = z[2];
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    return [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    return [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  }
  if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    return [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
}

/**
 * THE POSE A MATE IMPLIES. The one place (u, v, θ, side) becomes a {@link Placement}.
 *
 * `scale` and `scaleXYZ` are carried through from the component's existing placement rather than
 * stored on the mate: scale is not a planar degree of freedom, and putting it on the mate would give
 * the same number two homes.
 */
export function planarPlacement(plane: DatumPlane, mate: PlanarMate, base?: Placement): Placement {
  const { u: U, v: V, n: N } = planeBasis(plane);
  const rad = (mate.rotationDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const axisX: Vec3 = [U[0] * c + V[0] * s, U[1] * c + V[1] * s, U[2] * c + V[2] * s];
  // side +1: Y' = −sinθ·U + cosθ·V and Z' = +N.  side −1: Y' is mirrored and Z' = −N, which keeps the
  // basis right-handed (X' × Y' = Z') — a rigid placement cannot mirror, so a flipped part is a
  // 180° roll, exactly as a bottom-side footprint really is.
  const sy = mate.side;
  const axisY: Vec3 = [
    (-U[0] * s + V[0] * c) * sy,
    (-U[1] * s + V[1] * c) * sy,
    (-U[2] * s + V[2] * c) * sy,
  ];
  const axisZ: Vec3 = [N[0] * sy, N[1] * sy, N[2] * sy];
  return {
    position: [
      plane.origin[0] + U[0] * mate.u + V[0] * mate.v,
      plane.origin[1] + U[1] * mate.u + V[1] * mate.v,
      plane.origin[2] + U[2] * mate.u + V[2] * mate.v,
    ],
    quaternion: quaternionFromBasis(axisX, axisY, axisZ),
    scale: base?.scale ?? 1,
    ...(base?.scaleXYZ ? { scaleXYZ: base.scaleXYZ } : {}),
  };
}

/**
 * THE INVERSE — a world pose read back as mate parameters, and the OUT-OF-PLANE PART REPORTED.
 *
 * Every gesture produces a world pose (a gizmo position, a raycast hit, an imported placement). The
 * constraint says the out-of-plane translation and any tip/tilt do not survive. Discarding them is
 * correct; discarding them SILENTLY is not, because a user who dragged a part 4 mm off the board
 * would see it slide sideways with no explanation. So the residual comes back as a number a caller
 * can show.
 */
export interface PlanarProjection {
  u: number;
  v: number;
  rotationDeg: number;
  side: PlanarSide;
  /** Signed millimetres along the plane normal that the requested pose asked for and did not get. */
  offPlaneMm: number;
  /** Degrees of tip/tilt discarded — the angle between the requested local Z and ±N. */
  offNormalDeg: number;
}

/** Project a world pose onto a plane's three free parameters. Pure geometry; no document. */
export function projectPoseOntoPlane(
  plane: DatumPlane,
  pose: { position: Vec3; quaternion: [number, number, number, number] },
): PlanarProjection {
  const { u: U, v: V, n: N } = planeBasis(plane);
  const d: Vec3 = [
    pose.position[0] - plane.origin[0],
    pose.position[1] - plane.origin[1],
    pose.position[2] - plane.origin[2],
  ];
  const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const local = { position: [0, 0, 0] as Vec3, quaternion: pose.quaternion, scale: 1 };
  const zAxis = placementDirection(local, [0, 0, 1]);
  const xAxis = placementDirection(local, [1, 0, 0]);
  const zn = dot(zAxis, N);
  const side: PlanarSide = zn < 0 ? -1 : 1;
  // THE TIP/TILT IS MEASURED FROM THE SINE, NOT FROM `acos` OF THE COSINE.
  //
  // `acos` has an infinite derivative at 1, so a pose that is EXACTLY on the plane comes back as
  // 1.2e-6° of tilt from ordinary double rounding — measured. That number is what a UI shows a user
  // ("held to F.Cu, 0.0000012° discarded"), and a residual that is noise where the answer is zero is
  // a residual nobody can threshold. `atan2(|z × N|, |z · N|)` is well conditioned at both ends.
  const perp = Math.hypot(
    zAxis[1] * N[2] - zAxis[2] * N[1],
    zAxis[2] * N[0] - zAxis[0] * N[2],
    zAxis[0] * N[1] - zAxis[1] * N[0],
  );
  // The spin is read off the projection of local X into the plane. atan2(V·X, U·X) is θ by
  // construction of {@link planarPlacement}, on BOTH sides — the mirror there is applied to Y, not X.
  const xu = dot(xAxis, U);
  const xv = dot(xAxis, V);
  const rotationDeg =
    Math.hypot(xu, xv) < EPS ? 0 : ((Math.atan2(xv, xu) * 180) / Math.PI + 360) % 360;
  return {
    u: dot(d, U),
    v: dot(d, V),
    rotationDeg,
    side,
    offPlaneMm: dot(d, N),
    offNormalDeg: (Math.atan2(perp, Math.abs(zn)) * 180) / Math.PI,
  };
}

/* ── authoring ───────────────────────────────────────────────────────────────────────────────────── */

function withPlanar(doc: ThreeDDocument, planar: PlanarMate[]): ThreeDDocument {
  const assembly: AssemblyData = { ...(doc.assembly ?? { mates: [] }), planar };
  return { ...doc, isAssembly: true, assembly };
}

/**
 * THE SAME DOCUMENT WITHOUT THE NAMED MATES — so a rebuild can hold the forty components it CAN hold.
 *
 * MEASURED defect this closes: `ui/model/rebuild.ts` read `if (danglingPlanar.length === 0)
 * heldDoc = applyPlanarMates(doc0)`, so ONE mate whose plane had been deleted turned the snap-back
 * off for EVERY other held component on the board. A placement written behind the mate's back on any
 * of the others then persisted indefinitely, and only the dangling ones got an entry in `errors` —
 * while the comment above that line claimed "the guard is asked the same question FIRST and each
 * answer is recorded against its own component". Deleting one datum plane silently disabled the
 * acceptance bar's own must-fail control for the whole document.
 *
 * Dropping them here rather than teaching {@link applyPlanarMates} to skip them keeps that function's
 * refusal intact: a caller that hands it a dangling document still gets the sentence, and the ONE
 * caller entitled to proceed anyway is the rebuild, which reports each dangling mate against its own
 * component in `errors`. A refusal made optional inside the function is a refusal nobody gets.
 */
export function dropPlanarMates(doc: ThreeDDocument, mateIds: ReadonlySet<Id>): ThreeDDocument {
  if (mateIds.size === 0) return doc;
  const kept = planarMates(doc).filter((mate) => !mateIds.has(mate.id));
  return withPlanar(doc, kept);
}

/**
 * Hold a component on a plane. The pose is DERIVED immediately, so the document is never in a state
 * where the mate exists and the placement still says something else.
 *
 * Refuses a second mate on the same component: two planar constraints on one part have no defined
 * composition, and "the last one wins" is a rule nobody authored.
 */
export function addPlanarMate(
  doc: ThreeDDocument,
  spec: { id: Id; component: Id; plane: Id; u?: number; v?: number; rotationDeg?: number; side?: PlanarSide },
): ThreeDDocument {
  requireComponent(doc, spec.component, `cannot hold "${spec.component}" on plane "${spec.plane}"`);
  const existing = planarMateOf(doc, spec.component);
  if (existing) {
    throw new PlanarMateError(
      "planar-mate-already-held",
      `"${spec.component}" is already held on plane "${existing.plane}" by mate "${existing.id}". A ` +
        `component has one plane of reference; two would have no defined composition, and letting the ` +
        `later one win is a rule nobody wrote down. Move the existing mate, or remove it first.`,
    );
  }
  const mate: PlanarMate = {
    id: spec.id,
    component: spec.component,
    plane: spec.plane,
    u: spec.u ?? 0,
    v: spec.v ?? 0,
    rotationDeg: spec.rotationDeg ?? 0,
    side: spec.side ?? 1,
  };
  requirePlane(doc, mate);
  return applyPlanarMates(withPlanar(doc, [...planarMates(doc), mate]));
}

/** Release a component. Its placement stays where the mate last put it — a release is not a move. */
export function removePlanarMate(doc: ThreeDDocument, mateId: Id): ThreeDDocument {
  return withPlanar(
    doc,
    planarMates(doc).filter((m) => m.id !== mateId),
  );
}

/**
 * WRITE THE MATE PARAMETERS. This is the ONE writer, and every gesture goes through it — a drag, the
 * optimiser, an agent tool, a numeric field.
 *
 * A non-finite parameter is refused rather than stored: NaN propagates into the derived quaternion,
 * out to every pad, and finally into a route whose refusal names the geometry rather than the write
 * that caused it.
 */
export function setPlanarMateParams(
  doc: ThreeDDocument,
  component: Id,
  params: { u?: number; v?: number; rotationDeg?: number; side?: PlanarSide; plane?: Id },
): ThreeDDocument {
  const mate = planarMateOf(doc, component);
  if (!mate) {
    throw new PlanarMateError(
      "planar-mate-absent",
      `"${component}" is not held by a planar assembly constraint, so it has no mate parameters to ` +
        `write. Add one first — a free component is moved by its own placement, and this door exists ` +
        `precisely so a HELD one never is.`,
    );
  }
  const next: PlanarMate = {
    ...mate,
    // THE PLANE IS A PARAMETER TOO, and it has to be, because a footprint's copper layer is editable.
    // Re-projecting a pose against a NEW plane and then writing it through a mate that still names the
    // OLD one reports a plane the mate does not hold — a nearest fit dressed as a success, and the
    // exact shape `unheldComponents` cannot see (the placement it derives is self-consistent with the
    // stale plane). Measured on a footprint moved F.Cu → B.Cu: `held` said B.Cu, the mate said F.Cu,
    // and the part stayed at F.Cu's elevation with nothing reporting it.
    plane: params.plane ?? mate.plane,
    u: params.u ?? mate.u,
    v: params.v ?? mate.v,
    rotationDeg: params.rotationDeg ?? mate.rotationDeg,
    side: params.side ?? mate.side,
  };
  if (params.plane !== undefined) requirePlane(doc, next);
  for (const [field, value] of [
    ["u", next.u],
    ["v", next.v],
    ["rotationDeg", next.rotationDeg],
  ] as const) {
    if (!Number.isFinite(value)) {
      throw new PlanarMateError(
        "planar-mate-parameter-not-finite",
        `planar mate "${mate.id}" was asked to set ${field} = ${value} on "${component}". A ` +
          `non-finite parameter is refused here rather than stored: it becomes a NaN quaternion, then ` +
          `NaN pads, and finally a routing refusal that names the geometry instead of this write.`,
      );
    }
  }
  return applyPlanarMates(
    withPlanar(
      doc,
      planarMates(doc).map((m) => (m.id === mate.id ? next : m)),
    ),
  );
}

/**
 * RE-DERIVE EVERY HELD COMPONENT'S POSE. This is "the next rebuild" in the brief's must-fail control,
 * and `ui/model/rebuild.ts` calls it FIRST — before parameters, before any feature is evaluated — so
 * the snap-back is a property of the rebuild the clause names and not of a function only tests call.
 *
 * It is idempotent, it reads only the mates and the planes, and it discards BOTH ways a gesture can
 * write a second pose:
 *
 *   • `feature.placement`, which is re-derived from (u, v, θ, side); and
 *   • `bodyMeta[component].transform`, the gizmo's per-body pose, which is DELETED.
 *
 * The second one is the repair path the first version of this module did not have. Closing the write
 * doors does not undo a write that already landed — an import, an undo to a state authored before the
 * mate existed, or a document edited by an older build all arrive carrying one — and a held component
 * with a stale body transform has its body displaced from where the mate places it while its pads
 * follow the mate. That is copper and model disagreeing, and unlike a stray placement it used to be
 * PERMANENT: `unheldComponents` named it forever and no exported door cleared it.
 */
export function applyPlanarMates(doc: ThreeDDocument): ThreeDDocument {
  const mates = planarMates(doc);
  let features = doc.features;
  let bodyMeta = doc.bodyMeta;
  let changed = false;
  const lookup = planeLookup(doc);
  for (const mate of mates) {
    const feature = requireComponent(
      doc,
      mate.component,
      `planar mate "${mate.id}" cannot be applied`,
    );
    const plane = requirePlane(doc, mate, lookup);
    if (bodyMeta?.[mate.component]?.transform) {
      const { transform: _discarded, ...rest } = bodyMeta[mate.component]!;
      bodyMeta = { ...bodyMeta, [mate.component]: rest };
      changed = true;
    }
    const placement = planarPlacement(plane, mate, feature.placement);
    if (samePlacement(placement, feature.placement)) continue;
    features = { ...features, [mate.component]: { ...feature, placement } };
    changed = true;
  }
  // THE COMPONENT'S BODIES FOLLOW IT. See `componentBodies` — this is the second half of "a held
  // component", and without it moving a mate moved the copper and left the `.wrl` model behind.
  for (const [id, derived] of componentBodyPlacements({ ...doc, features })) {
    const body = features[id] as ExternalPartRef;
    if (samePlacement(derived, body.placement)) continue;
    features = { ...features, [id]: { ...body, placement: derived } };
    changed = true;
  }
  return changed ? { ...doc, features, ...(bodyMeta ? { bodyMeta } : {}) } : doc;
}

/**
 * EVERY BODY THAT BELONGS TO A COMPONENT, AND WHERE ITS COMPONENT PUTS IT.
 *
 * A placed electronic component is one thing with two kinds of feature: the PLACEMENT, which carries
 * the pads and is what a planar assembly constraint holds, and its MODEL BODIES — the `.wrl`/`.step`
 * solids the user actually sees. `ExternalPartRef.component` declares the relation and
 * `localPlacement` declares the offset, so a body's world pose is DERIVED exactly as a held
 * component's is, and there is one account of where the part is rather than two.
 *
 * MEASURED, and it is why this exists: on `interf_u.kicad_pcb` the projection emits 24 placements and
 * 23 model bodies. Before the relation, `setPlanarMateParams(doc, mate, { u: u + 5 })` moved C1's pad
 * from [83.185, −83.82] to [88.185, −83.82] and left C1's BODY at [83.185, −83.82, 1.6002], while
 * `unheldComponents` returned `[]`. That is the copper-and-model-disagree failure this package's
 * must-fail control is named after, on the only input production can produce.
 *
 * A body whose component is missing, or is not a placed component, is NOT derived here — it is
 * reported by {@link unheldComponents} as `dangling-body`, because inventing a pose for it is the
 * nearest fit this module exists to refuse.
 */
function componentBodyPlacements(doc: ThreeDDocument): Map<Id, Placement> {
  const out = new Map<Id, Placement>();
  for (const id of Object.keys(doc.features).sort()) {
    const body = doc.features[id];
    if (!body || body.type !== "externalPart" || !body.component || !body.localPlacement) continue;
    const owner = doc.features[body.component];
    if (!owner || owner.type !== "externalPart") continue;
    out.set(id, placementCompose(owner.placement, body.localPlacement));
  }
  return out;
}

/**
 * Why a body cannot be derived from its component, or `null` when it can. One sentence per state, so
 * a half-declared body ("component but no localPlacement") is never silently treated as free.
 */
function bodyDerivationRefusal(doc: ThreeDDocument, body: ExternalPartRef): string | null {
  if (!body.component) return null;
  if (!body.localPlacement)
    return (
      `"${body.id}" declares that it is a body of component "${body.component}" but states no ` +
      `localPlacement, so its pose in that component's frame is unknown. The relation and the offset ` +
      `are one declaration; half of it is not a smaller claim, it is an underivable one.`
    );
  const owner = doc.features[body.component];
  if (!owner)
    return (
      `"${body.id}" is a body of component "${body.component}", which is not a feature in this ` +
      `document. There is no frame to compose its pose in, so it is held by nothing.`
    );
  if (owner.type !== "externalPart")
    return (
      `"${body.id}" is a body of "${body.component}", which is a "${owner.type}" rather than a placed ` +
      `component. Only a placement has a component frame.`
    );
  return null;
}

function samePlacement(a: Placement, b: Placement): boolean {
  const near = (x: number, y: number): boolean => Math.abs(x - y) <= 1e-9;
  if (!a.position.every((value, i) => near(value, b.position[i]!))) return false;
  // A quaternion and its negation are the same rotation. Compare the rotation, not the four numbers.
  const dot = a.quaternion.reduce((sum, value, i) => sum + value * b.quaternion[i]!, 0);
  if (Math.abs(Math.abs(dot) - 1) > 1e-9) return false;
  if (!near(a.scale, b.scale)) return false;
  const ax = a.scaleXYZ ?? [1, 1, 1];
  const bx = b.scaleXYZ ?? [1, 1, 1];
  return ax.every((value, i) => near(value, bx[i]!));
}

/* ── the guard ───────────────────────────────────────────────────────────────────────────────────── */

export interface UnheldComponent {
  component: Id;
  mate: Id;
  kind: "placement-disagrees" | "body-transform" | "dangling" | "body-detached" | "dangling-body";
  /** How far the written pose is from the pose the mate holds, mm. `0` when there is no pose to compare. */
  driftMm: number;
  detail: string;
}

/**
 * EVERY COMPONENT WHOSE POSE SOMETHING WROTE BEHIND THE MATE'S BACK.
 *
 * This is the acceptance bar's must-fail control, made mechanical. A drag that writes a position the
 * mate does not hold shows up here, and the next {@link applyPlanarMates} discards it — the part
 * snaps back. So does a gizmo `bodyMeta.transform` and so does a detached model BODY, and the three
 * stay separate `kind`s because they need different SENTENCES: one says the placement was corrected,
 * one says the body jumped back to its pads, one says the body jumped back to its component. A single
 * "unheld" boolean would report all three as the same event, which is how the second one went
 * unrepaired for a release.
 */
export function unheldComponents(doc: ThreeDDocument): UnheldComponent[] {
  const out: UnheldComponent[] = [];
  const lookup = planeLookup(doc);
  for (const mate of planarMates(doc)) {
    // A DANGLING MATE IS THE MOST UNHELD A COMPONENT CAN BE, and this loop used to `continue` past it.
    //
    // That made the guard and the deriver disagree about the same document, silently and in the
    // optimistic direction: on a doc whose plane had been deleted, `unheldComponents` returned `[]`,
    // `assertComponentsHeld` said "everything is held", and `applyPlanarMates` — the rebuild — threw
    // `planar-mate-plane-missing` on the next line. A caller that checks before rebuilding was
    // surprised by a throw the check had just ruled out. `removeFeature` now drops a mate whose plane
    // or component it deletes, so this is the state an IMPORT, an undo, or a hand-edited file arrives
    // in rather than one this package can still produce — which is exactly why it must be named.
    const feature = doc.features[mate.component];
    const plane = lookup(mate.plane);
    if (!feature || feature.type !== "externalPart" || !plane) {
      const missing = !feature
        ? `component "${mate.component}" is not a feature in this document`
        : feature.type !== "externalPart"
          ? `"${mate.component}" is a "${feature.type}", not a placed component`
          : `datum plane "${mate.plane}" is not in this document`;
      out.push({
        component: mate.component,
        mate: mate.id,
        kind: "dangling",
        driftMm: 0,
        detail:
          `planar mate "${mate.id}" cannot hold anything: ${missing}. There is no pose to derive, so ` +
          `the component is not held by anything — and \`applyPlanarMates\` REFUSES this document ` +
          `rather than guessing a pose. Reporting it here is what keeps this guard and that rebuild ` +
          `saying the same thing about the same document.`,
      });
      continue;
    }
    const held = planarPlacement(plane, mate, feature.placement);
    if (!samePlacement(held, feature.placement)) {
      const drift = Math.hypot(
        held.position[0] - feature.placement.position[0],
        held.position[1] - feature.placement.position[1],
        held.position[2] - feature.placement.position[2],
      );
      out.push({
        component: mate.component,
        mate: mate.id,
        kind: "placement-disagrees",
        driftMm: drift,
        detail:
          `"${mate.component}" carries a placement its planar mate "${mate.id}" does not hold ` +
          `(${drift.toFixed(6)} mm away from the pose (u=${mate.u}, v=${mate.v}, ` +
          `θ=${mate.rotationDeg}°) implies on plane "${mate.plane}"). Something wrote the placement ` +
          `directly instead of the mate parameters; the next rebuild re-derives the pose and the ` +
          `component snaps back.`,
      });
    }
    if (doc.bodyMeta?.[mate.component]?.transform) {
      out.push({
        component: mate.component,
        mate: mate.id,
        kind: "body-transform",
        driftMm: 0,
        detail:
          `"${mate.component}" carries a per-body gizmo transform. The rebuild applies that to the ` +
          `BODY as a final step and \`componentPads\` cannot see it, so the part moves and its pads ` +
          `stay behind — copper and model disagreeing. The next rebuild DELETES the transform, so ` +
          `the body jumps back to its pads rather than staying where you put it. Move a held ` +
          `component through its mate.`,
      });
    }
  }
  // ── THE COMPONENT'S BODIES ────────────────────────────────────────────────────────────────────
  //
  // A body that declares a component is DERIVED from it (`componentBodyPlacements`), so writing its
  // placement directly is the same defect as writing a held component's, and it fails the same way:
  // the copper moves with the mate and the model stays where it was written. This pass is what lets
  // the guard SEE that — before it, moving a mate parameter on the real board moved C1's pad 5 mm and
  // left C1's body behind while this function returned `[]`.
  for (const id of Object.keys(doc.features).sort()) {
    const body = doc.features[id];
    if (!body || body.type !== "externalPart" || !body.component) continue;
    const refusal = bodyDerivationRefusal(doc, body);
    if (refusal) {
      out.push({
        component: id,
        mate: body.component,
        kind: "dangling-body",
        driftMm: 0,
        detail: refusal,
      });
      continue;
    }
    const owner = doc.features[body.component] as ExternalPartRef;
    const derived = placementCompose(owner.placement, body.localPlacement!);
    if (samePlacement(derived, body.placement)) continue;
    const drift = Math.hypot(
      derived.position[0] - body.placement.position[0],
      derived.position[1] - body.placement.position[1],
      derived.position[2] - body.placement.position[2],
    );
    out.push({
      component: id,
      mate: body.component,
      kind: "body-detached",
      driftMm: drift,
      detail:
        `"${id}" is a body of component "${body.component}" and carries a placement its component ` +
        `does not put it at (${drift.toFixed(6)} mm away). Something wrote the body's pose instead ` +
        `of moving the component; the next rebuild re-derives it from the component and the body ` +
        `snaps back. A body that moves without its pads is copper and model disagreeing.`,
    });
  }
  return out;
}

/** Throw on any unheld component, naming every one. */
export function assertComponentsHeld(doc: ThreeDDocument): void {
  const unheld = unheldComponents(doc);
  if (unheld.length === 0) return;
  throw new PlanarMateError(
    "planar-mate-unheld",
    `${unheld.length} component(s) carry a pose their planar assembly constraint does not hold:\n` +
      unheld.map((u) => `  • ${u.detail}`).join("\n"),
  );
}

/* ── the doors ───────────────────────────────────────────────────────────────────────────────────── */

/** What a drag actually did, so a UI can say "held to F.Cu" rather than swallowing the difference. */
export interface PlanarDragResult {
  doc: ThreeDDocument;
  mate: PlanarMate;
  projection: PlanarProjection;
}

/**
 * DRAG TO AN ABSOLUTE WORLD POSE. The door for any gesture that knows where the part should END UP —
 * a raycast onto the board, a numeric placement, an import.
 */
export function planarDragTo(
  doc: ThreeDDocument,
  component: Id,
  pose: { position: Vec3; quaternion?: [number, number, number, number] },
): PlanarDragResult {
  const mate = planarMateOf(doc, component);
  if (!mate) {
    throw new PlanarMateError(
      "planar-mate-absent",
      `"${component}" is not held by a planar assembly constraint, so there is no plane to drag it ` +
        `in. This door exists so a HELD component is never moved by writing its placement.`,
    );
  }
  const plane = requirePlane(doc, mate);
  const feature = requireComponent(doc, component, `cannot drag "${component}"`);
  const projection = projectPoseOntoPlane(plane, {
    position: pose.position,
    quaternion: pose.quaternion ?? feature.placement.quaternion,
  });
  const next = setPlanarMateParams(doc, component, {
    u: projection.u,
    v: projection.v,
    rotationDeg: projection.rotationDeg,
    side: projection.side,
  });
  return { doc: next, mate: planarMateOf(next, component)!, projection };
}

/**
 * DRAG BY A WORLD DELTA. The door for the transform gizmo, whose `BodyTransform` reports where the
 * PIVOT moved to — so the delta is `position − pivot`, and the rotation is a delta about that pivot.
 *
 * It is a thin adapter over {@link planarDragTo} rather than a second projection: one implementation
 * of "where does this pose land on the plane", two ways of naming the pose.
 */
export function planarDragBy(
  doc: ThreeDDocument,
  component: Id,
  delta: { translation: Vec3; rotation?: [number, number, number, number] },
): PlanarDragResult {
  const feature = requireComponent(doc, component, `cannot drag "${component}"`);
  const at = feature.placement;
  const position: Vec3 = [
    at.position[0] + delta.translation[0],
    at.position[1] + delta.translation[1],
    at.position[2] + delta.translation[2],
  ];
  const quaternion = delta.rotation
    ? quaternionMultiply(delta.rotation, at.quaternion)
    : at.quaternion;
  return planarDragTo(doc, component, { position, quaternion });
}

/**
 * WHAT A TRANSFORM GIZMO'S `BodyTransform` MEANS AS A WORLD DELTA.
 *
 * The editor anchors its gizmo proxy AT the pivot (`updateGizmo`: `pos = meta?.position ?? pivot`),
 * so `position` is where that pivot ended up and `position − pivot` is the translation the user
 * dragged. `quaternion` is the rotation applied about it, i.e. a DELTA, not an absolute orientation.
 *
 * This is stated here, next to {@link planarDragBy}, rather than inside the store, because it is the
 * one non-obvious thing in the routing: reading `position` as an absolute pose would teleport a part
 * to wherever its centroid happened to be, and the mistake would look like a working drag with a
 * strange offset.
 */
export function bodyTransformDelta(t: {
  position: readonly [number, number, number];
  quaternion: readonly [number, number, number, number];
  pivot: readonly [number, number, number];
}): { translation: Vec3; rotation: [number, number, number, number] } {
  return {
    translation: [
      t.position[0] - t.pivot[0],
      t.position[1] - t.pivot[1],
      t.position[2] - t.pivot[2],
    ],
    rotation: [t.quaternion[0], t.quaternion[1], t.quaternion[2], t.quaternion[3]],
  };
}

/** Hamilton product `a ⊗ b` — apply `b` first, then `a`. [x, y, z, w]. */
export function quaternionMultiply(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): [number, number, number, number] {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}
