export type Vec3 = [number, number, number];
export interface Skin { link: string; at_mm: Vec3; normal: Vec3; along: Vec3; rows: number; cols: number; pitch_mm: number; thickness_mm?: number; saturation_kpa?: number }
export interface TaxelGrid { centres: Vec3[]; normal: Vec3; along: Vec3; across: Vec3; at: Vec3; pitch: number; area: number; thickness: number; saturation: number; rows: number; cols: number }
export declare const TACTILE: 'tactile';
export declare const TACTILE_UNIT: 'kPa';
export declare const MAX_TAXELS_PER_SIDE: number;
export declare function skinProblems(skin: unknown): string[];
export declare function tactileEncoding(skin: Skin): { type: 'frames'; dtype: 'f32'; fields: string[]; endian: 'little'; shape: [number, number]; unit: 'kPa' };
export declare function tactileChannelProblems(channel: Record<string, unknown>): string[];
export declare function taxelGrid(skin: Skin): TaxelGrid;
export declare function taxelAt(grid: TaxelGrid, d: number[], n: number[], u: number[], v: number[]): number;
export declare function pressures(grid: TaxelGrid, forces: ArrayLike<number>): Float64Array;
export declare function totalForce(grid: TaxelGrid, kpa: ArrayLike<number>): number;
export declare function skinOfDesign(t: { id?: string; at: number[]; normal: number[]; along: number[]; rows: number; cols: number; pitch: number; thickness?: number; saturation?: number }, link: string): Skin;
export declare function heatColor(kpa: number, max: number): [number, number, number];
export declare function heatScale(grid: TaxelGrid, kpa: ArrayLike<number>): number;
export declare function readingAt(frames: ArrayLike<number>[], t: number): number[] | null;
