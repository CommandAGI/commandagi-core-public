/**
 * The light a design draws with (docs/formats.md § a lit interior): its own `<slot name="lighting">` and that of every
 * 3D document it places, where the placement puts it, at most 6 deep (a hall places a bay, the bay its luminaires).
 * Walked as the units are (../designUnits.ts): the page's loaded placed files, whose placements are already relative
 * to the open design's folder.
 */
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { PlacedLighting } from "@commandagi/3d-core/interior-lighting";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import type { LoadedPart } from "../../model/rebuild";
import { compose, mul, type Mat4 } from "../designUnits";

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function placedLighting(doc: ThreeDDocument, parts: ReadonlyMap<string, LoadedPart>, at: Mat4 = IDENTITY, prefix = "", depth = 0): PlacedLighting[] {
  const out: PlacedLighting[] = [];
  if (doc.lighting) out.push({ lighting: doc.lighting, matrix: at, prefix });
  if (depth >= 6) return out;
  for (const f of Object.values(doc.features ?? {})) {
    if (f.type !== "externalPart" || f.suppressed) continue;
    const loaded = parts.get(linkedModelCacheKey(f));
    const placedDoc = loaded?.kind === "document" ? loaded.doc : loaded?.kind === "mesh" ? loaded.document : undefined;
    if (!placedDoc) continue;
    const p = f.placement, s = (p.scale ?? 1) * (p.scaleXYZ?.[0] ?? 1);
    out.push(...placedLighting(placedDoc, parts, mul(at, compose(p.position, p.quaternion, s)), `${prefix}${f.id}/`, depth + 1));
  }
  return out;
}

/** A signature of the light: a rebuild that leaves it as it was keeps the baked light. */
export function lightingSignature(list: readonly PlacedLighting[]): string {
  let h = 2166136261;
  const text = JSON.stringify(list.map((l) => [l.prefix, l.matrix.map((v) => Math.round(v * 100) / 100), l.lighting]));
  for (let k = 0; k < text.length; k++) h = Math.imul(h ^ text.charCodeAt(k), 16777619);
  return `${list.length}:${(h >>> 0).toString(36)}`;
}
