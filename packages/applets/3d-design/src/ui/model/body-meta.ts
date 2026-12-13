/**
 * THE EFFECTIVE `BodyMeta` FOR A REBUILT DOCUMENT — one call, so a read site is one line.
 *
 * `doc.bodyMeta` is keyed on `body_N`, which the rebuild MINTS; a conductor declares its material and
 * electrical properties on the FEATURE, because that is what an author edits and what a parametric
 * change re-evaluates. `resolveBodyMeta` reconciles the two through a body's feature LINEAGE, and
 * this is that resolution applied to every body a rebuild produced.
 *
 * It exists because clause 1's "readable by ANYTHING that reads BodyMeta" was met at three read sites
 * out of roughly fifteen. The renderer, the optimiser's density lookup, the exporter and six panels
 * all read `doc.bodyMeta` directly — so a copper trace rendered in the default material, and an
 * optimiser minimising MASS valued it at the default density, while the mass readout beside it said
 * copper. Two answers to one question.
 */

import type { Id } from "@commandagi/3d-core/ids";
import type { BodyMeta } from "@commandagi/3d-core/materials";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { resolveDocumentBodyMeta } from "@commandagi/3d-core/conductor";

/** The shape of a rebuild's body lists that this needs, and nothing more. */
export interface RebuiltBodies {
  bodies?: readonly { id: string; featureIds?: readonly Id[] }[];
  meshBodies?: readonly { id: string; featureId?: Id }[];
  /** The document with what its placed files state of themselves (`model/rebuild-thin.ts` ThinRebuildResult). */
  linked?: ThreeDDocument;
}

/**
 * The document as its bodies are read: a placed file's bodies are named and described by what their file states
 * (`linked`); what this document says of a body is read from the document itself, so an edit shows before the next
 * rebuild.
 */
export function withPlacedFiles(doc: ThreeDDocument, linked: ThreeDDocument | undefined): ThreeDDocument {
  return linked
    ? {
        ...doc,
        features: { ...linked.features, ...doc.features },
        bodyMeta: Object.fromEntries(
          [...new Set([...Object.keys(linked.bodyMeta ?? {}), ...Object.keys(doc.bodyMeta ?? {})])].map((k) => [k, { ...linked.bodyMeta?.[k], ...doc.bodyMeta?.[k] }]),
        ),
      }
    : doc;
}

export function effectiveBodyMeta(
  doc: ThreeDDocument,
  rebuilt: RebuiltBodies | null | undefined,
): Record<string, BodyMeta> {
  return resolveDocumentBodyMeta(withPlacedFiles(doc, rebuilt?.linked), [
    ...(rebuilt?.bodies ?? []).map((b) => ({ bodyId: b.id, featureIds: b.featureIds ?? [] })),
    ...(rebuilt?.meshBodies ?? []).map((b) => ({
      bodyId: b.id,
      featureIds: b.featureId ? [b.featureId] : [],
    })),
  ]);
}
