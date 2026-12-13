/** Types for sim-rod.js (the rod kernel: XPBD Cosserat rods in SI units with plasticity, their ends and contact). */
export const MAX_ROD_SUBSTEPS: number;
export const ROD_SUBSTEP: number;
export const ROD_HOLDS: readonly ("pin" | "solder" | "crimp" | "insert")[];
export interface RodLaw {
    /** @unit kg/m */
    density: number;
    /** Axial force (N) against strain. */
    stretch: number | [number, number][] | { poly: number[] };
    /** EI (N·m²), one or [about d1, about d2]. */
    bend: number | [number, number];
    /** GJ (N·m²). */
    twist?: number;
    yield?: { strain?: number; curvature?: number | [number, number]; twist?: number };
    hardening?: number;
}
export function sectionGeometry(s: Record<string, unknown>, inner?: number): { A: number; I1: number; I2: number; J: number; c1: number; c2: number; ct: number; outer: number; contact: number };
export function rodLawOf(section: Record<string, unknown>, material?: Record<string, unknown>): { law: RodLaw; radius: number; outer: number; area: number };
export function rodLawError(law: unknown): string | null;
export function rodNodeCount(rod: { strands: unknown[][] }): number;
/** Each strand's rest shape now (metres), laid where the strand lies. */
export function rodRestShape(set: unknown): number[][][];
export function rodEnds(set: unknown): { node: number; hold: string; state: "held" | "inserted" | "released"; force: [number, number, number] }[];
/** How near a free tip must be to a socket's mouth to go in (m), and the least cosine between its end edge and the socket's axis. */
export const SEAT_REACH: number;
export const SEAT_COS: number;
/** How far into its socket a seated end is pressed: this share of the socket's depth. */
export const SEAT_DEPTH: number;
/** The fastest a lead slips in its socket (m/s). */
export const SLIP_SPEED: number;
/** Put a strand's free end into a socket while the world runs (the session's `seat`). → the attachment's index. */
/** Where a soldered or crimped strand's free end is at rest, in its body's frame (m), or null. */
export function restTipInBody(set: unknown, a: unknown): number[] | null;
export function seatRod(set: unknown, port: { node: number; socket?: string; body?: string; at: number[]; axis: number[]; depth: number; retention: number }, bodies?: { id: string; p: number[]; q: number[] }[]): number;
export function rodForceCounts(rod: Record<string, unknown>): { ends: number } | null;
