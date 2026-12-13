// @ts-nocheck — verbatim cad-x engine; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { OccApi, ShapeHandle } from "../../kernel/occ/api";

/**
 * Export the given shapes to STEP (ISO 10303-21) format as a single compound.
 * Returns null if there are no shapes to export.
 */
export function exportStep(occ: OccApi, shapes: ShapeHandle[]): string | null {
  if (!shapes || shapes.length === 0) return null;
  return occ.exportSTEP(shapes, true);
}
