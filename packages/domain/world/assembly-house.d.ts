export const CHIP_SIZES: string[];
export interface BasicPart { lcsc: string; mpn: string; package: string; category: string }
export interface AssemblyRules { house: string | null; library: Map<string, BasicPart> | null; basicOnly: boolean; minPackage: string | null; handSolder: boolean }
export interface AssemblyHouseSetting { house?: string; basicOnly?: boolean; minPackage?: string | null; handSolder?: boolean }
export const ASSEMBLY_HOUSES: Readonly<Record<string, { defaults: { basicOnly: boolean; minPackage: string; handSolder: boolean }; source: Record<string, unknown>; basic: Map<string, BasicPart> }>>;
export function chipSizeOf(name: string | null | undefined): string | null;
export function assemblyHouseOk(v: unknown): boolean;
export function assemblyRules(value: AssemblyHouseSetting | null | undefined): AssemblyRules | null;
export function partRefusals(rules: AssemblyRules | null, part: { ref?: string; lcsc?: string; package?: string }): string[];
export function boardRefusals(rules: AssemblyRules | null, parts: { ref?: string; lcsc?: string; package?: string }[]): { ref: string; reasons: string[] }[];
export function pickableParts(rules: AssemblyRules | null, opts?: { package?: string }): BasicPart[] | null;
