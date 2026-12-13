/** Types for materials.js (an engineering materials table, `materials/<name>.csv`). */
export const MATERIAL_COLUMNS: Readonly<Record<string, unknown>>;
export function csvCells(line: string): string[];
export function parseMaterials(text: string, where?: string): Record<string, unknown>[];
export function materialsAlong(tables: { address: string; text: string }[]): Record<string, unknown>[];
export function materialById<R extends { id?: unknown }>(id: string, rows: readonly R[]): R | null;
export function withGrade(body: Record<string, unknown>, find: (id: string) => { densityGCm3: number; friction?: number; restitution?: number } | null): Record<string, unknown>;
