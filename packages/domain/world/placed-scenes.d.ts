/** A placed document as a reader gives it: the document and the address of its file. */
export interface PlacedDocument { doc: object; at: string }
/** What of a 3D document the placing of scenes reads. */
export interface PlacingDocument {
    features?: Record<string, unknown>;
    scene?: Record<string, unknown>;
    environment?: unknown;
    dynamics?: { bindings?: readonly { feature: string }[] };
    placements?: readonly { id: string; device?: string }[];
}
export interface PlacedSceneOptions {
    /** The address of the placing file, or null where the reader knows only paths from its folder (the page). */
    at: string | null;
    /** The placed document a placement names (`holderAt`: the address of the file that holds the placement), or null when it is not read. */
    read: (feature: any, holderAt: string) => PlacedDocument | null | undefined;
}
export declare const FIELDS: Readonly<Record<string, unknown>>;
export declare const SETTINGS: readonly string[];
export declare function placementTransform(placement: unknown, where: string): { yaw: number; t: number[] };
export declare function carryScene(scene: Record<string, unknown>, opts: { id: string; T?: { yaw: number; t: number[] }; rebase?: (ref: string) => string; where?: string }): Record<string, unknown>;
export declare function placedScenes(doc: object, opts: PlacedSceneOptions): { scene: Record<string, unknown> | undefined; environment: unknown; bindings: { feature: string }[]; stated: Record<string, string>; units: string[] };
export declare function withPlacedScenes<D extends object>(doc: D, opts: PlacedSceneOptions): { doc: D; stated: Record<string, string> };
export declare function placingDocument(doc: unknown): PlacingDocument & { name?: string };
export declare function placedDocuments(doc: unknown, opts: { at: string; open: (address: string) => unknown }): Promise<PlacedSceneOptions['read']>;
