// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import { newId, type Id } from "./ids";
import type { ThreeDDocument, DatumPlane, Feature } from "./types";
import { normalizeEnvironment } from "./environment";
import {
  bodyStateAt,
  consumesBodyState,
  defaultConsumes,
  featureList as graphFeatureList,
  movePresentation,
  presentationOrder,
} from "./feature-graph";

export const BASE_PLANE_IDS = {
  XY: "plane_xy",
  XZ: "plane_xz",
  YZ: "plane_yz",
} as const;

/**
 * The built-in planes, named for the view that looks at them in the Z-up viewport and drawing (`standardViews.ts`,
 * `drawing-render.ts` VIEW_FRAMES): the top view looks down on XY, the front view at XZ, the right view at YZ.
 */
export function basePlanes(): Record<Id, DatumPlane> {
  return {
    [BASE_PLANE_IDS.XY]: {
      id: BASE_PLANE_IDS.XY,
      name: "Top (XY)",
      origin: [0, 0, 0],
      normal: [0, 0, 1],
      xAxis: [1, 0, 0],
      builtin: "XY",
    },
    [BASE_PLANE_IDS.XZ]: {
      id: BASE_PLANE_IDS.XZ,
      name: "Front (XZ)",
      origin: [0, 0, 0],
      normal: [0, 1, 0],
      xAxis: [1, 0, 0],
      builtin: "XZ",
    },
    [BASE_PLANE_IDS.YZ]: {
      id: BASE_PLANE_IDS.YZ,
      name: "Right (YZ)",
      origin: [0, 0, 0],
      normal: [1, 0, 0],
      xAxis: [0, 1, 0],
      builtin: "YZ",
    },
  };
}

export function newDocument(name = "Untitled"): ThreeDDocument {
  return {
    id: newId("doc"),
    name,
    units: "mm",
    planes: basePlanes(),
    features: {},
    parameters: {},
    bodyMeta: {},
    environment: normalizeEnvironment(undefined),
  };
}

/**
 * A name no other feature of `doc` has: `name` itself when it is free, else `name 2`, `name 3`, … (the first free
 * one). `except` is the feature being named, whose own name does not count against it. A name a document gets is
 * unique where it is made (owner, 2026-11-21: "there are bunches of 'chair's and 'light's").
 */
export function uniqueFeatureName(doc: Pick<ThreeDDocument, "features">, name: string, except?: string): string {
  const taken = new Set(
    Object.values(doc.features)
      .filter((f) => f.id !== except)
      .map((f) => f.name),
  );
  if (!taken.has(name)) return name;
  const base = name.replace(/ \d+$/, "");
  let n = 2;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/**
 * The name each feature is shown by: its own, or, where a file gives several features one name, that name and its
 * place among them (`chair`, `chair 2`, `chair 3`, in `order`). A file written before names were made unique, or by
 * hand, still lists every feature apart; the file is not changed. → id → name
 */
export function shownFeatureNames(features: readonly Pick<Feature, "id" | "name">[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const f of features) count.set(f.name, (count.get(f.name) ?? 0) + 1);
  const taken = new Set(features.map((f) => f.name));
  const seen = new Map<string, number>();
  const out = new Map<string, string>();
  for (const f of features) {
    if ((count.get(f.name) ?? 0) < 2) {
      out.set(f.id, f.name);
      continue;
    }
    let n = (seen.get(f.name) ?? 0) + 1;
    let shown = n === 1 ? f.name : `${f.name} ${n}`;
    while (n > 1 && taken.has(shown)) shown = `${f.name} ${++n}`;
    seen.set(f.name, n);
    taken.add(shown);
    out.set(f.id, shown);
  }
  return out;
}

/**
 * Add a feature, CAPTURING ITS BODY-STATE EDGE as it does.
 *
 * This is the moment the old `order` array's implicit "and whatever came before" becomes an explicit
 * dependency. A feature that reads the running body set (a modifier, a boolean, a `combine`) records
 * every body-producing feature that exists right now; after that no list position can change what it
 * depends on, which is what makes a presentation reorder incapable of breaking a reference.
 *
 * `at` is a PRESENTATION index — where the author wants it to appear in the left-hand list. It is a
 * preference, and like every preference it is honoured only where the graph admits it.
 */
export function addFeature(doc: ThreeDDocument, feature: Feature, at?: number): ThreeDDocument {
  // The name a feature is made with is unique in its document: a second "chair" is "chair 2" (owner, 2026-11-21).
  const named =
    typeof feature.name === "string" && feature.name !== uniqueFeatureName(doc, feature.name, feature.id)
      ? ({ ...feature, name: uniqueFeatureName(doc, feature.name, feature.id) } as Feature)
      : feature;
  const bound =
    consumesBodyState(named) && named.consumes === undefined
      ? ({ ...named, consumes: defaultConsumes(named, doc.features, bodyStateAt(doc)) } as Feature)
      : named;
  const next: ThreeDDocument = { ...doc, features: { ...doc.features, [bound.id]: bound } };
  const order = presentationOrder(next).filter((id) => id !== bound.id);
  const insertAt = at === undefined || at >= order.length ? order.length : Math.max(0, at);
  order.splice(insertAt, 0, bound.id);
  return { ...next, presentation: { ...(next.presentation ?? {}), order } };
}

/**
 * Author a whole list of features in sequence and return just the document fields they produce —
 * `features` plus the `presentation` arrangement.
 *
 * For a builder that has the entire part in hand (the fixture authors, the demo builders). Each
 * feature lands through {@link addFeature}, so a cut, a fillet or a boolean CAPTURES ITS BODY-STATE
 * EDGE from what already exists. Dropping the same features into a Record and listing their ids in an
 * `order` array used to say that by implication; with `order` gone it says nothing at all, and a cut
 * that names nothing is a cut with no defined place in the graph.
 */
export function authoredFeatures(
  features: Feature[],
): Pick<ThreeDDocument, "features" | "presentation"> {
  let doc = { features: {}, presentation: { order: [] } } as unknown as ThreeDDocument;
  for (const feature of features) doc = addFeature(doc, feature);
  return { features: doc.features, presentation: doc.presentation };
}

export function updateFeature(
  doc: ThreeDDocument,
  id: Id,
  patch: Partial<Feature>,
): ThreeDDocument {
  const existing = doc.features[id];
  if (!existing) return doc;
  return {
    ...doc,
    features: { ...doc.features, [id]: { ...existing, ...patch } as Feature },
  };
}

export function removeFeature(doc: ThreeDDocument, id: Id): ThreeDDocument {
  const features = { ...doc.features };
  delete features[id];
  // A PLANAR MATE IS A DEPENDENCY EDGE ON BOTH ENDS (L2), so deleting either end deletes the mate.
  //
  // `PlanarMate.plane` and `.component` are documented as references and were not edges anywhere:
  // deleting the datum plane a footprint is held on, or the component itself, left the mate pointing
  // at nothing. `applyPlanarMates` then REFUSED the whole document by name on the next rebuild — a
  // correct refusal produced by an ordinary delete that nothing had warned about. `removeComponent`
  // already filtered the assembly's ordinary `mates` for exactly this reason; this is the same rule,
  // one level up, where every delete goes through.
  const planar = doc.assembly?.planar?.filter((m) => m.component !== id && m.plane !== id);
  const assembly =
    planar && planar.length !== doc.assembly!.planar!.length
      ? { ...doc.assembly!, planar }
      : doc.assembly;
  const presentation = doc.presentation
    ? {
        ...doc.presentation,
        ...(doc.presentation.order
          ? { order: doc.presentation.order.filter((f) => f !== id) }
          : {}),
        ...(doc.presentation.groups
          ? {
              groups: doc.presentation.groups.map((g) => ({
                ...g,
                members: g.members.filter((m) => m !== id),
              })),
            }
          : {}),
      }
    : undefined;
  return {
    ...doc,
    features,
    ...(assembly ? { assembly } : {}),
    ...(presentation ? { presentation } : {}),
  };
}

/**
 * Move a feature in the left-hand list. THROWS `FeatureOrderError`, naming the dependency, when the
 * destination would show it on the wrong side of a real edge — the document's edges are untouched
 * either way. Re-exported from `feature-graph.ts` so the one implementation has one home.
 */
export const moveFeature = movePresentation;

/** The features in PRESENTATION order — what the left-hand list shows. Not an evaluation order. */
export function featureList(doc: ThreeDDocument): Feature[] {
  return graphFeatureList(doc);
}
