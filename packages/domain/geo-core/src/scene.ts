/**
 * **A SCENE — the recipe for one look at the world.**
 *
 * ## A scene is a RECIPE, and that is a claim about what it does not hold
 *
 * A {@link GeoScene} names layers by id, annotations by id, alerts by id, and a view. It holds no
 * cells, no positions, no rendered anything. Opening a scene means resolving those ids against the
 * streams they reference and projecting again — so a scene shared in January and opened in June
 * shows June's data through January's framing, which is the behaviour a saved view is FOR.
 *
 * The alternative — a scene that snapshots its values — is a different artefact with a different
 * name: that is a run recording, and the platform already has the right model for it
 * (a snapshot is a POINT IN A RUN, not a second file). A scene that quietly became a snapshot would
 * be neither: stale data wearing a live badge.
 *
 * ## A mission is a scene with an objective
 *
 * {@link GeoScene.objective} is the one field that turns a saved view into a task. It is free text
 * because the objective is for a person or an agent to read, and structuring it here would be
 * inventing a task vocabulary that `packages/domain/core`'s already owns.
 *
 * ## The scene is where attribution is assembled
 *
 * {@link sceneAttribution} walks scene → layers → streams → sources and returns the credits the whole
 * composition owes. This is the function a renderer calls to build the notice at the bottom of the
 * frame, and it is here rather than in `layer.ts` because a frame shows several layers and each one
 * knowing only its own credits is how the third one gets left off.
 */

import type { LayerManifest, LayerStreamRef } from "./layer.js";
import type { GeoSource } from "./source.js";
import { collectAttribution } from "./source.js";
import type { ViewState } from "./view.js";

/** One layer's placement in a scene. The layer itself lives elsewhere; this is the composition. */
export interface SceneLayer {
  readonly layerId: string;
  readonly enabled: boolean;
  readonly opacity: number;
  /** Draw order, ascending. Explicit rather than array position so a reorder is a value change. */
  readonly z: number;
}

/**
 * WHICH SLICE OF TIME the scene shows.
 *
 * `live` carries a `trailingMs` because "live" on a map always means a window — a trail, a
 * last-hour-of-detections, a rolling average — and a scene that says `live` without saying how much
 * history it includes cannot be reproduced.
 */
export type SceneTime =
  | { readonly kind: "live"; readonly trailingMs: number }
  | { readonly kind: "window"; readonly fromMs: number; readonly toMs: number };

/** A saved look at the world, and optionally a task to perform on it. */
export interface GeoScene {
  readonly id: string;
  readonly label: string;
  readonly view: ViewState;
  readonly layers: readonly SceneLayer[];
  readonly annotationIds: readonly string[];
  readonly alertIds: readonly string[];
  readonly time: SceneTime;
  /** What a run of this scene is FOR. Free text — see this module's header. */
  readonly objective?: string;
  readonly createdBy: string;
  readonly createdAt: number;
}

/** The enabled layers of a scene, in draw order (ascending `z`, then id for stability). */
export function sceneDrawOrder(scene: GeoScene): SceneLayer[] {
  return scene.layers
    .filter((l) => l.enabled)
    .sort((a, b) => a.z - b.z || a.layerId.localeCompare(b.layerId));
}

/**
 * EVERY STREAM this scene reads, deduplicated by integral path.
 *
 * A layer id the scene names but the caller did not supply is an error, not a skip: a scene that
 * silently renders without one of its layers is a scene showing less than it claims, and the missing
 * layer is invisible precisely because it is missing.
 */
export function sceneStreamRefs(
  scene: GeoScene,
  layers: Readonly<Record<string, LayerManifest>>,
): LayerStreamRef[] {
  const out: LayerStreamRef[] = [];
  const seen = new Set<string>();
  for (const sl of sceneDrawOrder(scene)) {
    const manifest = layers[sl.layerId];
    if (!manifest) {
      throw new Error(
        `sceneStreamRefs: scene ${scene.id} references layer ${sl.layerId}, which was not supplied; ` +
          `rendering without it would show less than the scene claims`,
      );
    }
    for (const s of manifest.streams) {
      if (seen.has(s.integral)) continue;
      seen.add(s.integral);
      out.push(s);
    }
  }
  return out;
}

/**
 * EVERY CREDIT this scene owes, in stable (source-id) order.
 *
 * A source referenced by a layer but absent from `sources` throws. An uncreditable source is the one
 * case where carrying on quietly is a licence violation rather than a display defect.
 */
export function sceneAttribution(
  scene: GeoScene,
  layers: Readonly<Record<string, LayerManifest>>,
  sources: Readonly<Record<string, GeoSource>>,
): string[] {
  const refs = sceneStreamRefs(scene, layers);
  const ordered = [...new Set(refs.map((r) => r.sourceId))].sort();
  const resolved = ordered.map((id) => {
    const s = sources[id];
    if (!s) {
      throw new Error(
        `sceneAttribution: scene ${scene.id} reads source ${id}, which was not supplied; ` +
          `its licence terms are unknown and the frame cannot be credited`,
      );
    }
    return s;
  });
  return collectAttribution(resolved);
}

/**
 * Is every layer in this scene one that may claim to be live?
 *
 * Returns the layer ids that may NOT. An empty array means the scene's "live" badge is honest; a
 * non-empty one is the list a renderer must degrade or annotate. It is deliberately a list rather
 * than a boolean: "the scene is not live" is useless to a user, and "the AIS layer is stale" is
 * actionable.
 */
export function sceneLiveExceptions(
  scene: GeoScene,
  layers: Readonly<Record<string, LayerManifest>>,
  verdicts: Readonly<Record<string, { readonly ok: boolean }>>,
): string[] {
  if (scene.time.kind !== "live") return [];
  const out: string[] = [];
  for (const sl of sceneDrawOrder(scene)) {
    const manifest = layers[sl.layerId];
    if (!manifest) continue;
    if (manifest.currency !== "live") continue;
    if (!verdicts[sl.layerId]?.ok) out.push(sl.layerId);
  }
  return out.sort();
}
