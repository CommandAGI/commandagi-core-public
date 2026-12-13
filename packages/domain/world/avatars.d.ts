/** Types for avatars.js (generated avatars for an account, an agent or a person with no photo; docs/regions.md § avatars). */
export declare function idHash(id: string): number;
export declare function ditherCells(id: string, n?: number): boolean[];
export declare function ditherAvatar(id: string, opts?: { fg?: string; bg?: string; size?: number | string | null; cells?: number }): string;
export declare function shapesAvatar(id: string, palette: string[], opts?: { width?: number; height?: number; label?: string | null; attrs?: string }): string;
