// @ts-nocheck — verbatim cad-x engine; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { OccApi, ShapeHandle } from "../../kernel/occ/api";

/**
 * Export the given shapes to IGES format.
 * Returns null if there are no shapes to export.
 */
export function exportIges(occ: OccApi, shapes: ShapeHandle[]): string | null {
  return shapes.length ? occ.exportIGES(shapes) : null;
}
