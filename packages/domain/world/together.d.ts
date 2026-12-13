/** Together (docs/matrix/together.md): people in one place of the Matrix. */
export const CELL_ZOOM: number;
export const VISIBILITY: readonly ["hidden", "party", "everyone"];
export const EMOTES: readonly string[];
export const MAX_BODIES: number;
export const CHAT_MAX: number;
export type Visibility = "hidden" | "party" | "everyone";
export interface Cell {
  z: number;
  x: number;
  y: number;
  key: string;
}
export interface WalkerFrame {
  at: [number, number, number];
  yaw: number;
  pitch: number;
  mode: "walk" | "fly";
  bodies?: [string, number, number, number, number, number, number, number][];
  look?: string;
}
export function cellOf(lat: number, lon: number, z?: number): Cell & { fx: number; fy: number };
export function cellKey(text: string): Cell | null;
export function cellsOfInterest(lat: number, lon: number): string[];
export function distanceM(a: readonly number[], b: readonly number[]): number;
export function offsetM(a: readonly number[], b: readonly number[]): [number, number];
export function visibility(raw: unknown): Visibility;
export function walkerFrame(raw: unknown): WalkerFrame | null;
export function chatLine(raw: unknown): string | null;
export function emote(raw: unknown): string | null;
export function mayShow(
  from: { id: string; visibility?: unknown; party?: string | null; blocks?: ReadonlySet<string> } | null,
  to: { id: string; visibility?: unknown; party?: string | null; blocks?: ReadonlySet<string> } | null,
): boolean;
export function interestRadius(distances: readonly number[], k: number): number;
export function followSteer(
  me: { at: readonly number[]; yaw?: number } | null,
  leader: { at: readonly number[] } | null,
  opts?: { near?: number; run?: number; jump?: number },
): { heading: number; forward: number; distance: number } | null;
