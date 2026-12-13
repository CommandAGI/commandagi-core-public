/** Types of awareness.js for the api worker (data/home-awareness.ts). */
export interface ListingEntry { name: string; kind: "file" | "folder"; edited?: string }
export interface Listing { folder: string; entries: ListingEntry[]; recent: string[]; omitted: number }
export interface MenuEntry { ref: string; name: string; hint?: string }
export interface Look { folder: string; app: { id: string; name: string } | null; readOnly: boolean; listing: Listing; menu: MenuEntry[] }
export type AwareSuggestion = { ref: string } | { prompt: string; about?: string; makes?: string };
export interface Awareness { focus: string; line: string; suggestions: AwareSuggestion[] }
export const SUGGESTIONS_MAX: number;
export const LINE_MAX: number;
export const PROMPT_MAX: number;
export const AWARENESS_INSTRUCTIONS: string;
export const AWARENESS_SCHEMA: { name: string; schema: unknown };
export function lookOf(input: unknown): Look;
export function placeKey(look: Look): string;
export function fingerprint(text: string): string;
export function lookBasis(look: Look, facts?: string): string;
export function weighLook(previous: string | null, look: Look): "major" | "minor";
export function awarenessBrief(look: Look, facts?: { agent?: string; account?: { threads?: string[]; files?: string[]; agents?: string[] }; before?: string }): string;
export function checkAwareness(answer: unknown, look: Look): Awareness | null;
export function keepAwareness(kept: unknown, look: Look): Awareness | null;
