/**
 * THE ROLLBACK MARKER. A person may roll the feature history back to a feature: the part is built up to it, as it was
 * then, and a feature added there goes in after it. The features after the marker are not suppressed (their own
 * suppression is the person's, and stays as it was): the build reads the document as if they were. The marker is the
 * file's (`presentation.rollback`, the root's `rollback` attribute in code), so it is saved and opens where it was left.
 */
import { featureList } from "@commandagi/3d-core/document";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";

/** The feature the marker stands after, or null at the end (no marker, or one that names no feature or the last one). */
export function rollbackOf(doc: ThreeDDocument): string | null {
  const marker = doc.presentation?.rollback;
  if (!marker || !doc.features[marker]) return null;
  const list = featureList(doc);
  return list.length && list[list.length - 1]!.id !== marker ? marker : null;
}

/** The document with the marker after feature `marker` (null: at the end, no marker). */
export function withRollback(doc: ThreeDDocument, marker: string | null): ThreeDDocument {
  const { rollback: _, ...rest } = doc.presentation ?? {};
  const presentation = marker ? { ...rest, rollback: marker } : rest;
  return { ...doc, presentation: Object.keys(presentation).length ? presentation : undefined } as ThreeDDocument;
}

/** The document as built with the marker after feature `marker`: every feature after it left out. The same document
 *  when there is no marker, or the marker names no feature (it was deleted, or an undo took it away). */
export function rolledBackDocument(doc: ThreeDDocument, marker: string | null): ThreeDDocument {
  if (!marker || !doc.features[marker]) return doc;
  const list = featureList(doc);
  const at = list.findIndex((f) => f.id === marker);
  if (at < 0 || at === list.length - 1) return doc;
  const features = { ...doc.features };
  for (const f of list.slice(at + 1)) if (!f.suppressed) features[f.id] = { ...f, suppressed: true } as Feature;
  return { ...doc, features };
}

/** Where a feature added while the marker stands goes in the feature list: right after the marker's feature. */
export function insertionIndex(doc: ThreeDDocument, marker: string | null): number | undefined {
  if (!marker || !doc.features[marker]) return undefined;
  const order = doc.presentation?.order ?? featureList(doc).map((f) => f.id);
  const at = order.indexOf(marker);
  return at < 0 ? undefined : at + 1;
}
