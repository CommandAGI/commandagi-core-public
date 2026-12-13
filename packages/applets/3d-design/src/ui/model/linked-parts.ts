/**
 * THE BODIES OF A LINKED SELECTION (docs/regions.md § linked selection): a rendered body's part keys, and which bodies a
 * selection names. A body's keys are its `<body>`'s id and its engineering part number and MPN
 * (`@commandagi/world/part-identity.js`), so a line of the BOM tab (the roll-up merges one part number's bodies into
 * one line) names every body of its part number. A placed mesh (`mesh_<placement>`) is the `<body>` of its placement.
 * No React and no three.js: the viewport draws what this answers.
 */
import type { BodyMeta } from "@commandagi/3d-core/materials";
import { partKeys, samePart } from "@commandagi/world/part-identity.js";

/** A body as the rebuild made it: its id and the features it came from (a placed mesh's is its placement). */
export interface RenderedBody {
  id: string;
  featureIds?: readonly string[];
}

/** The `<body>` id whose metadata a rendered body wears: its own, else the first feature it came from that has one. */
export function metaIdOf(body: RenderedBody, meta: Record<string, BodyMeta>): string {
  if (meta[body.id]) return body.id;
  return body.featureIds?.find((f) => meta[f]) ?? body.id;
}

/**
 * The `<body>` data a rendered body wears: the document as linked (`RebuildResult.linked`, what each placed file states
 * of its bodies under `<placement>/<id>`, at any depth), else the document's own. A nested part's bodies carry their
 * part number only there: with the document's own, a BOM line named one board of the twelve tiles that place it.
 */
export function renderedMeta(doc: { bodyMeta?: Record<string, BodyMeta> }, linked?: { bodyMeta?: Record<string, BodyMeta> } | null): Record<string, BodyMeta> {
  return linked?.bodyMeta ?? doc.bodyMeta ?? {};
}

/** A rendered body's part keys (`id:`, `pn:`, `mpn:`). */
export function bodyKeys(body: RenderedBody, meta: Record<string, BodyMeta>): string[] {
  const id = metaIdOf(body, meta);
  const e = meta[id]?.engineering;
  return partKeys({ id, partNumber: e?.partNumber, mpn: e?.mpn });
}

/** The rendered bodies a selection's keys name, by their rendered ids. */
export function bodiesNamed(bodies: readonly RenderedBody[], meta: Record<string, BodyMeta>, keys: readonly string[]): string[] {
  if (!keys.length) return [];
  return bodies.filter((b) => samePart(bodyKeys(b, meta), keys)).map((b) => b.id);
}
