/** Types for design-diff.js (a semantic diff of a design between two versions; docs/engineering.md § what changed). */
type Vec3 = [number, number, number];
export interface Change { from: number; to: number; delta: number }
export interface FaceSummary { index: number; center: Vec3; normal: Vec3; area: number; type?: string }
export interface BodySummary {
    id: string; key: string; name: string; features: string[]; partNumber?: string; material?: string;
    bounds: { min: Vec3; max: Vec3 }; volumeMm3: number; areaMm2: number; centerOfMass: Vec3; massG?: number; noMass?: string;
    faces: FaceSummary[];
}
export interface ThreeDSummary {
    kind: '3d'; name: string;
    parameters: Record<string, { value: number; unit?: string; tolerance?: unknown }>;
    features: Record<string, { type: string; name?: string; fields: Record<string, unknown> }>;
    checks: Record<string, string>;
    sheets: string[];
    bodies: BodySummary[];
    errors: Record<string, string>;
    bom?: { lines: Record<string, unknown>[]; cost: Record<string, number>; uncosted: number };
    /** What the code states of its parts' logistics, its assembly steps and its fastener stacks (design-summary.ts). */
    logistics: { parts: Record<string, { name: string; qty?: number; ref?: string; engineering: Record<string, unknown> }>; steps: Record<string, Record<string, unknown>>; fasteners: Record<string, Record<string, unknown>> };
}
export interface CircuitSummary {
    kind: 'circuit'; name?: string; board: boolean;
    parts: { ref: string; value?: string; footprint?: string; symbol?: string; fields: Record<string, string>; pins: number; at?: { x: number; y: number; rot: number; side: 'top' | 'bottom' } }[];
    nets: Record<string, string[]>;
    copper: Record<string, { runs: number; arcs: number; vias: number; pours: number; lengthMm: number; layers: string[] }>;
}
export type DesignSummary = ThreeDSummary | CircuitSummary;
export interface FacePair { a: number; b: number; offset: number; distance: number; by: Vec3; area: Change }
/** A face one feature made in both versions whose normal changed (`madeBy`): how far it turned. */
export interface FaceTurn { a: number; b: number; madeBy: string; angle: number; distance: number; by: Vec3; area: Change }
export interface FaceMatch { unchanged: number; moved: FacePair[]; reshaped: FacePair[]; turned: FaceTurn[]; added: number[]; removed: number[] }
export interface FieldChange { field: string; from?: unknown; to?: unknown }
export interface BodyChange {
    key: string; name: string; a: string; b: string;
    volumeMm3: Change; areaMm2: Change; massG?: Change;
    bounds: { from: { min: Vec3; max: Vec3 }; to: { min: Vec3; max: Vec3 }; size: { from: Vec3; to: Vec3 } };
    centerOfMass: { from: Vec3; to: Vec3; distance: number };
    material?: { from: string | null; to: string | null };
    partNumber?: { from: string | null; to: string | null };
    faces: FaceMatch;
}
export interface BodyBrief { key: string; id: string; name: string; volumeMm3: number; massG?: number; faces: number }
export interface ThreeDDiff {
    kind: '3d'; same: boolean;
    parameters: { added: { name: string; value: number; unit?: string }[]; removed: { name: string; value: number; unit?: string }[]; changed: { name: string; from: number; to: number; unit?: string; tolerance?: { from: unknown; to: unknown } }[] };
    features: { added: { id: string; type: string; name?: string }[]; removed: { id: string; type: string; name?: string }[]; changed: { id: string; type: string; name?: string; fields: FieldChange[] }[] };
    checks: { added: string[]; removed: string[]; changed: { id: string; from: string; to: string }[] };
    bodies: { added: BodyBrief[]; removed: BodyBrief[]; changed: BodyChange[]; unchanged: number };
    totals: { volumeMm3: Change; massG: Change & { unweighed: { from: number; to: number } }; faces: number; facesMoved: number };
    bom?: { added: { part: string; partNumber?: string; quantity: number }[]; removed: { part: string; partNumber?: string; quantity: number }[]; changed: { part: string; partNumber?: string; quantity: number; fields: FieldChange[] }[]; cost: Record<string, Change>; uncosted: { from: number; to: number } };
    errors?: { from: Record<string, string>; to: Record<string, string> };
    /** Each part's statements, each assembly step and each fastener stack: added, removed, or changed by dotted field. */
    logistics: { parts: LogisticsChanges<{ id: string; name: string }>; steps: LogisticsChanges<{ id: string }>; fasteners: LogisticsChanges<{ id: string }> };
}
export interface LogisticsChanges<T> { added: T[]; removed: T[]; changed: (T & { fields: FieldChange[] })[] }
export interface CircuitDiff {
    kind: 'circuit'; same: boolean; board: { from: boolean; to: boolean };
    parts: { added: { ref: string; value?: string; footprint?: string }[]; removed: { ref: string; value?: string; footprint?: string }[]; changed: { ref: string; fields: FieldChange[] }[]; moved: { ref: string; from: CircuitSummary['parts'][number]['at'] | null; to: CircuitSummary['parts'][number]['at'] | null; distance?: number }[] };
    nets: { added: { name: string; pins: string[] }[]; removed: { name: string; pins: string[] }[]; renamed: { from: string; to: string }[]; changed: { name: string; added: string[]; removed: string[] }[] };
    connections: { moved: { pin: string; from: string | null; to: string | null }[] };
    copper: { changed: { net: string; from: CircuitSummary['copper'][string] | null; to: CircuitSummary['copper'][string] | null; lengthMm: Change }[] };
}
export type DesignDiff = ThreeDDiff | CircuitDiff;
export interface ChangeMarks { faces: { body: string; index: number; change: 'moved' | 'reshaped' | 'turned' | 'added' }[]; points: { at: Vec3; change: 'removed' | 'left' }[] }
export function matchFaces(a: FaceSummary[], b: FaceSummary[], tolerance?: { position: number; area: number; normal: number }): FaceMatch;
export function designDiff(a: DesignSummary, b: DesignSummary): DesignDiff;
export function designDiffLines(d: DesignDiff): string[];
export function changeMarks(d: DesignDiff, a?: ThreeDSummary): ChangeMarks;
/** What a circuit editor paints on the version after, by name (`circuitMarks`). */
export interface CircuitMarks { parts: Record<string, 'added' | 'changed' | 'rewired' | 'moved'>; nets: Record<string, 'added' | 'renamed' | 'changed'>; pins: Record<string, 'moved' | 'added'> }
export function circuitMarks(d: DesignDiff): CircuitMarks;
export function signed(n: number, digits?: number): string;
