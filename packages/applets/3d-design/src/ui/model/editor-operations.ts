/**
 * WHAT THE 3D EDITOR'S OWN OPERATIONS DO TO A DOCUMENT (`../../editor-operations.ts`): the editor's store and a host
 * without the editor (`../../editor-operation-document.ts`: the api Worker, the local host) both call these, so an
 * emboss or a fillet of every edge is the same features wherever it runs.
 *
 * Pure: no store, no kernel. The kernel's part (the edges of the rebuilt bodies) arrives as `TopoRef`s.
 */
import { addFeature } from "@commandagi/3d-core/document";
import { newId } from "@commandagi/3d-core/ids";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import type { Feature, ThreeDDocument, TopoRef } from "@commandagi/3d-core/types";
import type { ChamferAllEdgesOptions, EmbossTextOptions, FilletAllEdgesOptions, SaveViewOptions } from "../../editor-operation-types";

/**
 * The document with one more named view (`<view>` in the file's code), keyed by its name made an id unique among the
 * document's views (`view`, `view-2` …), with what its camera rides when one is given.
 */
export function saveViewDocument(doc: ThreeDDocument, { name, camera, ride }: SaveViewOptions): ThreeDDocument {
  const views = doc.views ?? [];
  const base = name.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "view";
  const taken = new Set(views.map((v) => v.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return { ...doc, views: [...views, { id, name: name.trim(), camera, ...(ride ? { ride } : {}) }] };
}

/**
 * Text on a face: its outlines (`sketch`: `textSketch` of the centred contours) become a sketch on the face, extruded
 * out of it (emboss) or into it (engrave); or, with `wrap`, one wrapText feature that lays them around a curved face.
 */
export function embossDocument(doc: ThreeDDocument, { face, depth, mode, wrap }: EmbossTextOptions, sketch: Sketch): ThreeDDocument {
  const emboss = mode === "emboss";
  if (wrap) return addFeature(doc, { id: newId("feat"), name: emboss ? "Wrap Emboss" : "Wrap Engrave", type: "wrapText", face, sketch, depth, mode });
  const sketchId = newId("feat");
  const next = addFeature(doc, { id: sketchId, name: emboss ? "Emboss Text" : "Engrave Text", type: "sketch", plane: { type: "face", ref: face }, sketch });
  return addFeature(next, {
    id: newId("feat"),
    name: emboss ? "Emboss" : "Engrave",
    type: "extrude",
    profile: { sketch: sketchId },
    distance: depth,
    operation: emboss ? "add" : "cut",
    // An engraving cuts into the body (against the face's normal); an emboss rises along it.
    reverse: !emboss,
  });
}

/** One round over the given edges (every edge of every body). */
export const filletEdgesFeature = (edges: TopoRef[], { radius }: FilletAllEdgesOptions): Feature => ({ id: newId("feat"), name: "Fillet", type: "fillet", edges, radius });

/** One bevel over the given edges (every edge of every body). */
export const chamferEdgesFeature = (edges: TopoRef[], { distance }: ChamferAllEdgesOptions): Feature => ({ id: newId("feat"), name: "Chamfer", type: "chamfer", edges, distance });

/** The document with a sketch feature's geometry changed by `change` (on a copy). Throws when `id` is no sketch. */
export function editSketch(doc: ThreeDDocument, id: string, change: (sketch: Sketch) => void): ThreeDDocument {
  const f = doc.features[id];
  if (!f || f.type !== "sketch") throw new Error(`${id} is not a sketch of this part`);
  const sketch: Sketch = structuredClone(f.sketch);
  change(sketch);
  return { ...doc, features: { ...doc.features, [id]: { ...f, sketch } } };
}
