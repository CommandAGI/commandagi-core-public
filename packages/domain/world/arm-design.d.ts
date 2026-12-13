/** Types for arm-design.js (docs/formats.md § an arm-design study). Millimetres, kilograms, seconds. */
import type { CheckRecord } from './studies.js';

export declare const ARM_DESIGN: 'arm-design';
export declare const ARM_DESIGN_UNITS: 'mm-kg-s';
export declare const ARM_QUANTITIES: Readonly<Record<'coverage' | 'manipulability.min' | 'torque.ratio' | 'torque.dynamic', Readonly<{ unit: string; passes: 'least' | 'most' }>>>;
export declare const VARY_FIELDS: readonly ['origin_mm', 'offset_mm', 'tip_mm'];
export declare const MAX_POINTS: number;
export declare const MAX_VARIANTS: number;
export declare const MAX_OBSTACLES: number;
export type Vec3 = [number, number, number];
/** One `<vary>`: a component of a link's origin or offset (by its joint), or of the tool point. */
export interface ArmVary { id: string; field?: string; joint?: string; axis: string; values: number[] }
/** One `<obstacle>`: a box (mm, the model frame), or with `wall` a bin open at its top. */
export interface ArmObstacle { id: string; min: Vec3; max: Vec3; wall?: number }
export declare function obstacleBoxes(o: { min: Vec3; max: Vec3; wall?: number }): { min: Vec3; max: Vec3 }[];
export interface ArmVariantScores {
    coverage: number; reached: number; collided: number; met?: Record<string, number>; sampled: number; volume_mm3: number;
    manipulability: { min: number | null };
    torque: { ratio: number | null; joint?: string | null; nm?: number | null; rated?: number | null };
    dynamic?: { needed: { ratio: number | null; joint?: string | null }; duration_s: number } | null;
}
export interface ArmCriterion { id: string; quantity: string; limit: number; value: number | null; status: 'pass' | 'fail' | 'unknown'; detail: string }
/** A ranked variant as a sweep's evidence keeps it (`checks.json` `variants`). */
export interface ArmRankedVariant { rank: number; id: string; values: Record<string, number>; scores: ArmVariantScores; criteria: ArmCriterion[] }
export declare const varyField: (v: { field?: string } | null | undefined) => string;
export declare const varyPlace: (v: ArmVary) => string;
export declare const armChannel: (definition: unknown) => { kinematics: { links: { joint: string; origin_mm: Vec3; offset_mm?: Vec3 }[]; tip_mm?: Vec3 }; dynamics: unknown } | null;
export declare function workspacePoints(w: { min: Vec3; max: Vec3; step: number }): Vec3[];
export declare function armVariants(study: { vary?: { id: string; values: number[] }[] }): { id: string; values: Record<string, number> }[];
export declare function writtenValues(definition: unknown, study: { vary?: ArmVary[] }): Record<string, number | undefined>;
/** A `dynamics.links[]` entry: a link's body in its joint's frame (mm, kg, kg·m²). */
export interface ArmBody { after: string; cad?: string; mass_kg: number; com_mm: Vec3; inertia_kg_m2: number[]; hulls_mm: Vec3[][]; cad_volume_mm3?: number; run?: string }
export declare function variantDefinition<D>(definition: D, study: { vary?: ArmVary[] }, values: Record<string, number>, options?: { run?: string | null; bodies?: Record<string, ArmBody> }): D;
/** The parameters a link's part declares for its far joint's origin and, on the last body, the tool point. */
export declare const CAD_PARAMETERS: Readonly<{ origin_mm: readonly ['origin_x', 'origin_y', 'origin_z']; tip_mm: readonly ['tip_x', 'tip_y', 'tip_z'] }>;
export declare const HULL_POINTS: number;
export declare const CAD_PIECES: number;
/** What a variant's links read from CAD need built: each link that names its part, and its parameters' values. */
export interface CadRead { after: string; cad: string; values: Record<string, number>; varied: string[] }
export declare function cadLinks(doc: unknown, study?: { vary?: ArmVary[] }): CadRead[];
/** One body of a link's part as the 3D kernel answers it (mm; inertia at a density of 1, mm⁵, row-major 3 × 3). */
export interface CadBuiltBody { id: string; grams: number; noMass?: string; volume: number; centre: Vec3; inertia: number[]; positions: ArrayLike<number>; indices: ArrayLike<number> }
export declare function cadBody(bodies: CadBuiltBody[], link: { after: string; cad: string }): ArmBody;
/** A link's part (a ref from the definition `file`'s folder) as a path in the study's folder. */
export declare function linkPartPath(file: string, cad: string): string;
/** The document the 3D kernel builds for a link's part: its graph with `values` set on the parameters it declares. */
export declare function linkPartDoc(graph: { nodes?: Record<string, { type?: string; inputs?: Record<string, unknown> }> }, values: Record<string, number>): { docText: string; parameters: string[] };
/** The bodies of a link's part from the 3D kernel's `observe` answer, as cadBody takes them. */
export declare function linkPartBodies(at: string, values: Record<string, number>, answer: { observation?: unknown; meshes?: { id: string; positions: string; indices: string }[] } | null | undefined): CadBuiltBody[];
/** The text whose content id is the machine an arm-design study varies (`inputs.part`): the definition's and its links' parts'. */
export declare function armMachineText(file: string, text: string, definition: unknown, read: (path: string) => Promise<string | null>): Promise<string>;
export declare function variedBodies(definition: unknown, study: { vary?: ArmVary[] }): string[];
export declare function sweepBodies(reads: CadRead[], links: { after: string; cad: string; values: Record<string, number>; body: ArmBody }[]): Record<string, ArmBody>;
export declare function armDesignProblems(study: unknown, options?: { definition?: unknown }): CheckRecord[];
export declare function armQuantity(scores: ArmVariantScores, quantity: string): number | null;
