/** Types for world-model.js: a file placed in a world's model (a 3D assembly in code) by its ref. */
export interface PlacedFile {
  ref: string;
  name?: string;
  position?: [number, number, number] | number[];
}
export declare const WORLD_MODEL_ENDINGS: readonly string[];
export declare const WORLD_MODEL_FILE: string;
export declare function designOfUnits(name: string, design: { description?: string; units?: Record<string, unknown>[] }): string;
export declare function placedPartId(code: string | null, ref: string): string;
export declare function withPlacedFile(code: string, part: PlacedFile): string | null;
export declare function newWorldModel(name: string, part: PlacedFile): string;
