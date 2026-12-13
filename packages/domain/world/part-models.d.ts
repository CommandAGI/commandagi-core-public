/** A distributor's part → its KiCad 3D model (docs/part-renders.md): types for part-models.js. */
export interface PartFacts {
  manufacturer?: string;
  mpn?: string;
  description?: string;
  /** The distributor's parameters by name ("Package / Case", "Supplier Device Package", "Series" …). */
  attributes?: Record<string, string>;
}
/** The model path under KiCad's `3dmodels/`, and which kind of rule named it (`series`, `package`, `chip:<family>`). */
export function kicadModelOfPart(part: PartFacts | null | undefined): { model: string; rule: string } | null;
export const PART_MODEL_PATHS: readonly string[];
export const PART_RENDERS_FOLDER: string;
export function partRenderPath(model: string): string;
