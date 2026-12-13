/** Types for sim-touch.js (the one picker and pin-state reader of every simulation surface). */
export const FINGER_PX: number;
export type TouchKind = "pin" | "part" | "port";
export interface TouchCandidate { kind: TouchKind; id: string; screen: readonly [number, number]; depth: number }
export function resolvePress<C extends TouchCandidate>(at: readonly [number, number], candidates: Iterable<C>, reach?: number): C | null;
export function pressRing(reach?: number): [number, number][];
export class TouchPointers {
  get count(): number;
  press(id: number, x: number, y: number): void;
  lift(id: number): void;
  move(id: number, x: number, y: number): { zoom: number; dx: number; dy: number } | null;
}
/** A socket of a rod set (`rod.sockets`), metres in its body's frame, else the world's. */
export interface SimSocket { id: string; body?: string; at: number[]; axis: number[]; depth: number; retention: number }
export interface SocketGrid { count: number; byId: Map<string, SimSocket> }
export type ConnectorState = "free" | "aligned" | "seated" | "pulled-out";
/** A rod end that can go into a socket, as the engine reads it each frame (`connectors`). */
export interface SimConnector { particles: string; node: number; inner: number; state: ConnectorState; socket: string | null }
export function socketGrid(sockets?: readonly SimSocket[]): SocketGrid;
/** The sockets within a cell of a tip (world), each with the tip and its direction in that socket's body's frame. */
export function socketsNear(grid: SocketGrid, tip: number[], dir: number[], poseOf: (body: string) => { p: number[]; q: number[] } | null): { s: SimSocket; t: number[]; d: number[] }[];
export function alignedSocket(grid: SocketGrid, tip: number[], dir: number[], poseOf: (body: string) => { p: number[]; q: number[] } | null, taken?: ReadonlySet<string>): SimSocket | null;
export function rodConnectors(rod: unknown, x: ArrayLike<number>, grid: SocketGrid, poseOf: (body: string) => { p: number[]; q: number[] } | null): Omit<SimConnector, "particles">[];
