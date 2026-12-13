/** Types for countries.js — ISO 3166-1 by alpha-3. */
export const COUNTRIES: Readonly<Record<string, readonly [string, string, readonly [number, number] | null]>>;
export function countryName(id: string): string | null;
export function countryPoint(id: string): readonly [number, number] | null;
