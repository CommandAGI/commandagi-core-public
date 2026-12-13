/**
 * GHOSTING IS A RENDER MODE. There is no ghost geometry, and there is no ghost feature.
 *
 * > Jacob: "be able to drag footprints or view their component ghosts directly in the PCB edit mode
 * > of a 3D part."
 *
 * A PCB editor's "component ghost" is traditionally a second drawing — a courtyard outline on a
 * silk-ish layer, authored beside the real part, kept in step by hand. Here a component IS a 3D body
 * and the ghost is that same body drawn translucent, so there is nothing to keep in step: a ghost
 * cannot disagree with the part it is a ghost of, because it is the part.
 *
 * ── WHY THIS TAKES A BodyMeta MAP AND NOT A DOCUMENT ─────────────────────────────────────────────
 *
 * A render mode may not change the document. That is enforced BY SHAPE here rather than by a
 * promise: this module never sees a {@link import("./types").ThreeDDocument}, so there is no
 * geometry, no feature and no material it could write. It transforms the RESOLVED body-meta map — the
 * same projection `applySemanticVisibilityToBodyMeta` (model/visibility-groups.ts) already produces
 * for the layer eye, and the same one `resolveDocumentBodyMeta` (model/conductor.ts) produces for
 * copper. Ghosting composes with both by construction.
 *
 * ── A GHOST IS NOT A HIDE, AND `visible` IS NEVER TOUCHED ────────────────────────────────────────
 *
 * Ghosting exists so you can see THROUGH a part to the copper under it. A ghost you cannot see is a
 * hide, and this module writes `visible` nowhere: an authored hide stays hidden, a layer toggled off
 * stays off, and ghosting a hidden body is a no-op the caller can see through the returned map. That
 * is also why the opacity window is closed at BOTH ends — `1` is not a ghost and `0` is a hide, and
 * silently accepting either would give one gesture two meanings.
 *
 * The material's colour, metalness and roughness are CARRIED THROUGH. A ghosted copper trace is
 * still copper; replacing it with a neutral translucent grey would be a second appearance for one
 * body, which is exactly the thing this file exists not to have.
 */

import { DEFAULT_MATERIAL, type BodyMeta } from "./materials";

/** Nominal ghost opacity. Enough to read the silhouette, transparent enough to route under. */
export const DEFAULT_GHOST_OPACITY = 0.25;

export class GhostError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "GhostError";
  }
}

export interface GhostRequest {
  /** Body ids to draw translucent. Ids the map does not carry still get an entry — see below. */
  bodies: readonly string[];
  /** Strictly between 0 and 1. Defaults to {@link DEFAULT_GHOST_OPACITY}. */
  opacity?: number;
}

/**
 * The resolved body-meta map with the requested bodies drawn translucent.
 *
 * A body id the input map does not carry still gets an entry, built on {@link DEFAULT_MATERIAL}: a
 * body with no authored metadata is the COMMON case (most bodies are never named), and refusing to ghost exactly those would make the feature work only on parts
 * somebody had already customised.
 */
export function ghostedBodyMeta(
  bodyMeta: Readonly<Record<string, BodyMeta>>,
  request: GhostRequest,
): Record<string, BodyMeta> {
  const opacity = request.opacity ?? DEFAULT_GHOST_OPACITY;
  if (!Number.isFinite(opacity)) {
    throw new GhostError(
      "ghost-opacity-not-finite",
      `ghost opacity is ${opacity}. A non-finite opacity reaches the renderer as an undefined blend ` +
        `and the part is drawn as whatever the GPU makes of NaN.`,
    );
  }
  if (opacity <= 0 || opacity >= 1) {
    throw new GhostError(
      "ghost-opacity-out-of-range",
      `ghost opacity must be strictly between 0 and 1; got ${opacity}. ${
        opacity <= 0
          ? "Zero is a HIDE, and hiding is `visible: false` on the body or its layer tag group — a " +
            "second way to spell it would leave the eye icon and the ghost disagreeing."
          : "One is not a ghost at all, and accepting it would make 'ghost' a gesture that sometimes " +
            "does nothing with no way to tell."
      }`,
    );
  }
  const next: Record<string, BodyMeta> = { ...bodyMeta };
  for (const id of new Set(request.bodies)) {
    const current = bodyMeta[id];
    const material = current?.material ?? DEFAULT_MATERIAL;
    next[id] = { ...(current ?? {}), material: { ...material, opacity } };
  }
  return next;
}

/*
 * `bodiesFromFeatures(bodies, features)` WAS HERE AND IS DELETED, NOT MOVED.
 *
 * It mapped a feature set to the ids the rebuild gives bodies, by lineage — and it had no caller
 * outside its own test, because the two surfaces that ghost today do not have a body list to map.
 * `Board3D` ghosts LINKED PARTS, whose body id IS their feature id (`rebuild.ts`: "we tessellate it
 * into a FIRST-CLASS body whose id === feature.id"), and `resolveDocumentBodyMeta`
 * (model/conductor.ts) already owns lineage resolution for everything else. A well-tested pure
 * function nothing calls is the shape this repo has a guard against; one implementation per thing is
 * the reason there is not a second lineage walk here.
 */
